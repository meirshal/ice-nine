/**
 * SamplePipeline orchestration test -- exercises step ordering, the
 * skip/lost-race short-circuits, and the durable mark-failed step without a
 * real Workflows engine.
 *
 * `cloudflare:workers` is mocked with a stub WorkflowEntrypoint (plain class
 * holding ctx/env) and `step.do` runs the callback immediately while
 * recording step names. Retry/backoff configs are the engine's concern --
 * here a throwing step throws straight through, which models "retries
 * exhausted" for the mark-failed assertions.
 */

import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/env';

vi.mock('cloudflare:workers', () => ({
  WorkflowEntrypoint: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

// Import AFTER the mock so the class extends the stub.
const { SamplePipeline } = await import('../src/workflows/sample-pipeline');
type SamplePipelineParams = import('../src/workflows/sample-pipeline').SamplePipelineParams;

interface FakeStep {
  do: ReturnType<typeof vi.fn>;
  names: string[];
}

/** step.do that runs callbacks immediately, recording invocation order. */
function makeStep(): FakeStep {
  const names: string[] = [];
  return {
    names,
    do: vi.fn(async (name: string, _config: unknown, callback: () => Promise<unknown>) => {
      names.push(name);
      return callback();
    }),
  };
}

function makeEnv(kvSeed: Record<string, string> = {}): { env: Env; kvStore: Map<string, string> } {
  const kvStore = new Map<string, string>(Object.entries(kvSeed));
  const env = {
    KV: {
      get: async (k: string) => kvStore.get(k) ?? null,
      put: async (k: string, v: string) => {
        kvStore.set(k, v);
      },
      delete: async (k: string) => {
        kvStore.delete(k);
      },
    } as unknown as KVNamespace,
  } as unknown as Env;
  return { env, kvStore };
}

function makePipeline(env: Env) {
  return new SamplePipeline({} as ExecutionContext, env);
}

function makeEvent(params: SamplePipelineParams) {
  return { payload: params, timestamp: new Date(), instanceId: 'test-instance' };
}

function record(kvStore: Map<string, string>, jobId: string) {
  const raw = kvStore.get(`sample-pipeline:${jobId}`);
  return raw ? (JSON.parse(raw) as { status: string; failedStep?: string; bytes?: number }) : null;
}

const seedRecord = (jobId: string, status: string, extra: Record<string, unknown> = {}) => ({
  [`sample-pipeline:${jobId}`]: JSON.stringify({
    jobId,
    status,
    createdAt: '2026-07-01T00:00:00Z',
    updatedAt: '2026-07-01T00:00:00Z',
    ...extra,
  }),
});

describe('SamplePipeline orchestration', () => {
  it('runs create-record -> long-io -> finalize in order on the happy path', async () => {
    const { env, kvStore } = makeEnv();
    const step = makeStep();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('hello world'));

    try {
      const result = await makePipeline(env).run(
        makeEvent({ jobId: 'job-1' }) as never,
        step as never,
      );

      expect(step.names).toEqual(['create-record', 'long-io', 'finalize']);
      expect(result).toEqual({ jobId: 'job-1', bytes: 'hello world'.length });
      expect(record(kvStore, 'job-1')?.status).toBe('done');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('skip short-circuits: an already-done record stops after create-record', async () => {
    const { env, kvStore } = makeEnv(seedRecord('job-2', 'done'));
    const step = makeStep();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      const result = await makePipeline(env).run(
        makeEvent({ jobId: 'job-2' }) as never,
        step as never,
      );

      // Skip must NOT fall through to long-io / finalize.
      expect(step.names).toEqual(['create-record']);
      expect(result).toEqual({ skipped: 'already-done' });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(record(kvStore, 'job-2')?.status).toBe('done'); // never regressed
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('lost-race stops cleanly: a record another instance advanced is left alone', async () => {
    // 'failed' is outside long-io's owned states ('created'/'fetched') --
    // same clean-stop path as any status another instance owns.
    const { env, kvStore } = makeEnv(seedRecord('job-3', 'failed'));
    const step = makeStep();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      const result = await makePipeline(env).run(
        makeEvent({ jobId: 'job-3' }) as never,
        step as never,
      );

      expect(step.names).toEqual(['create-record', 'long-io']);
      expect(result).toEqual({ skipped: 'lost-race' });
      expect(fetchSpy).not.toHaveBeenCalled(); // no billed I/O on a lost race
      expect(record(kvStore, 'job-3')?.status).toBe('failed'); // status not regressed
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('resumes a half-finished record: long-io skips the fetch, finalize completes it', async () => {
    const { env, kvStore } = makeEnv(seedRecord('job-4', 'fetched', { bytes: 42 }));
    const step = makeStep();
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    try {
      const result = await makePipeline(env).run(
        makeEvent({ jobId: 'job-4' }) as never,
        step as never,
      );

      expect(step.names).toEqual(['create-record', 'long-io', 'finalize']);
      expect(result).toEqual({ jobId: 'job-4', bytes: 42 });
      expect(fetchSpy).not.toHaveBeenCalled(); // resume never re-pays the I/O
      expect(record(kvStore, 'job-4')?.status).toBe('done');
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('marks failed via a durable step when long-io exhausts retries, then rethrows', async () => {
    const { env, kvStore } = makeEnv();
    const step = makeStep();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('nope', { status: 500 }));

    try {
      await expect(
        makePipeline(env).run(makeEvent({ jobId: 'job-5' }) as never, step as never),
      ).rejects.toThrow('long-io: fetch failed with 500');

      // mark-failed runs as its OWN step, not a bare write in the catch.
      expect(step.names).toEqual(['create-record', 'long-io', 'mark-failed']);
      expect(record(kvStore, 'job-5')).toMatchObject({
        status: 'failed',
        failedStep: 'long-io',
      });
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('surfaces the original error even when mark-failed itself keeps failing', async () => {
    // Record already exists at 'created' and every KV write fails: long-io's
    // advance write throws, and mark-failed's write throws too. The ORIGINAL
    // error must surface, not mark-failed's.
    const { env } = makeEnv(seedRecord('job-6', 'created'));
    (env.KV as { put: unknown }).put = async () => {
      throw new Error('kv down');
    };
    const step = makeStep();
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('hello'));

    try {
      await expect(
        makePipeline(env).run(makeEvent({ jobId: 'job-6' }) as never, step as never),
      ).rejects.toThrow('kv down');
      expect(step.names).toEqual(['create-record', 'long-io', 'mark-failed']);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
