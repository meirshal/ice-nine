/**
 * Queue-handler test -- exercises the dispatch / ack / retry logic on a
 * synthetic MessageBatch without spinning up a real Queue.
 *
 * The vitest-pool-workers pool provides the Workers runtime types and a
 * real isolate; we simulate `MessageBatch` with plain objects that match
 * the shape the handler reads.
 */

import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { Env, JobEnvelope } from '../src/env';

interface FakeMessage<T> {
  id: string;
  timestamp: Date;
  attempts: number;
  body: T;
  ack: ReturnType<typeof vi.fn>;
  retry: ReturnType<typeof vi.fn>;
}

function makeMessage<T>(body: T, attempts = 0): FakeMessage<T> {
  return {
    id: `msg-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: new Date(),
    attempts,
    body,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

function makeBatch(messages: FakeMessage<JobEnvelope>[]) {
  return {
    queue: 'ice-nine-main-test',
    messages,
    ackAll: vi.fn(),
    retryAll: vi.fn(),
  };
}

function makeEnv(overrides: Partial<Env> = {}): Env {
  const kvStore = new Map<string, string>();
  return {
    NODE_ENV: 'test',
    BYPASS_CRONS: 'false',
    // Bindings are only invoked when a handler runs; the sample-job we use
    // here short-circuits Hyperdrive on import failure, so a thin stub is
    // enough for the unit test.
    HYPERDRIVE: {
      connectionString: 'postgres://stub:stub@localhost:5432/stub',
    } as unknown as Hyperdrive,
    BUCKET: {} as R2Bucket,
    KV: {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvStore.set(k, v);
      },
      delete: async (k: string) => {
        kvStore.delete(k);
      },
    } as unknown as KVNamespace,
    MAIN_QUEUE: {
      send: vi.fn(),
      sendBatch: vi.fn(),
    } as unknown as Queue<JobEnvelope>,
    AGENT_1: {
      fetch: vi.fn(async () => new Response('{}', { status: 200 })),
    } as unknown as Fetcher,
    SAMPLE_PIPELINE: {
      create: vi.fn(async () => ({ id: 'wf-instance-test' })),
    } as unknown as Workflow,
    ...overrides,
  };
}

function makeCtx(): ExecutionContext {
  return {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
    props: {},
  } as unknown as ExecutionContext;
}

describe('queue handler', () => {
  it('acks a valid sample-job message', async () => {
    const validMsg = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: 'hello' },
    });
    const batch = makeBatch([validMsg]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(validMsg.ack).toHaveBeenCalledTimes(1);
    expect(validMsg.retry).not.toHaveBeenCalled();
  });

  it('drops (acks) messages with an unknown job type', async () => {
    const unknownTypeMsg = makeMessage<JobEnvelope>({
      type: 'no-such-job',
      payload: {},
    });
    const batch = makeBatch([unknownTypeMsg]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(unknownTypeMsg.ack).toHaveBeenCalledTimes(1);
    expect(unknownTypeMsg.retry).not.toHaveBeenCalled();
  });

  it('drops (acks) messages whose payload fails Zod validation', async () => {
    // `sample-job` requires a non-empty `message` string.
    const invalidPayloadMsg = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: '' },
    });
    const batch = makeBatch([invalidPayloadMsg]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(invalidPayloadMsg.ack).toHaveBeenCalledTimes(1);
    expect(invalidPayloadMsg.retry).not.toHaveBeenCalled();
  });

  it('retries with exponential backoff when the handler throws transiently', async () => {
    // process-document throws if the R2 object is missing; that's a
    // representative "transient" error from the handler's point of view.
    const transientMsg = makeMessage<JobEnvelope>(
      {
        type: 'process-document',
        payload: {
          documentId: 'doc-1',
          objectKey: 'missing/object',
        },
      },
      /* attempts = */ 1,
    );
    const batch = makeBatch([transientMsg]);

    const env = makeEnv({
      BUCKET: {
        get: async () => null,
      } as unknown as R2Bucket,
    });

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      env,
      makeCtx(),
    );

    expect(transientMsg.ack).not.toHaveBeenCalled();
    expect(transientMsg.retry).toHaveBeenCalledTimes(1);
    const [retryArgs] = transientMsg.retry.mock.calls[0] ?? [];
    expect(retryArgs).toMatchObject({ delaySeconds: expect.any(Number) });
    // attempts=1 -> 30 * 2^1 = 60s, capped at 900.
    expect(retryArgs.delaySeconds).toBe(60);
  });

  it('handles mixed batches: valid + unknown + invalid in one call', async () => {
    const a = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: 'ok' },
    });
    const b = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { notAField: true } as unknown,
    });
    const batch = makeBatch([a, b]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(a.ack).toHaveBeenCalledTimes(1);
    expect(b.ack).toHaveBeenCalledTimes(1); // invalid payload -> drop
    expect(a.retry).not.toHaveBeenCalled();
    expect(b.retry).not.toHaveBeenCalled();
  });

  it('accepts envelopes with meta and still validates', async () => {
    const msgWithMeta = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: 'hello' },
      meta: {
        traceparent: '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01',
        enqueuedAt: '2026-07-16T00:00:00Z',
      },
    });
    const batch = makeBatch([msgWithMeta]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(msgWithMeta.ack).toHaveBeenCalledTimes(1);
    expect(msgWithMeta.retry).not.toHaveBeenCalled();
  });

  it('accepts envelopes without meta (backward compat)', async () => {
    const msgWithoutMeta = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: 'hello' },
    });
    const batch = makeBatch([msgWithoutMeta]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(msgWithoutMeta.ack).toHaveBeenCalledTimes(1);
    expect(msgWithoutMeta.retry).not.toHaveBeenCalled();
  });

  it('poison payload always throws', async () => {
    const poisonMsg = makeMessage<JobEnvelope>({
      type: 'sample-job',
      payload: { message: 'hello', poison: true },
    });
    const batch = makeBatch([poisonMsg]);

    await worker.queue!(
      batch as unknown as MessageBatch<JobEnvelope>,
      makeEnv(),
      makeCtx(),
    );

    expect(poisonMsg.ack).not.toHaveBeenCalled();
    expect(poisonMsg.retry).toHaveBeenCalledTimes(1);
  });
});
