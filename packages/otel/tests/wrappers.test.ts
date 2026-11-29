import { afterEach, describe, expect, it, vi } from 'vitest';
import { instrumentFetch, instrumentQueue, instrumentScheduled, withQueueMessageSpan } from '../src/wrappers';
import { formatTraceparent, newSpanContext } from '../src/trace';
import { activeSpan, queueMeta } from '../src/context';
import { logger } from '@ice-nine/common';

const env = {
  CORALOGIX_DOMAIN: 'eu2.coralogix.com', CORALOGIX_SEND_DATA_KEY: 'k',
  INFR_ENV: 'dev', OTEL_SERVICE_NAME: 'test-worker',
};

function captureExports() {
  const bodies: any[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string));
    return new Response('{}');
  }));
  return bodies;
}
const makeCtx = () => {
  const tasks: Promise<unknown>[] = [];
  return { ctx: { waitUntil: (p: Promise<unknown>) => tasks.push(p) }, tasks };
};

afterEach(() => vi.unstubAllGlobals());

describe('instrumentFetch', () => {
  it('creates a SERVER root span, honors incoming traceparent, flushes via waitUntil', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const remote = newSpanContext(true);
    const handler = instrumentFetch(async () => new Response('ok', { status: 201 }));
    const req = new Request('https://x.test/api/thing', {
      headers: { traceparent: formatTraceparent(remote) },
    });
    const res = await handler(req, env, ctx as never);
    expect(res.status).toBe(201);
    await Promise.all(tasks);
    const span = bodies[0].resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.name).toBe('GET /api/thing');
    expect(span.kind).toBe(2);
    expect(span.traceId).toBe(remote.traceId);
    expect(span.parentSpanId).toBe(remote.spanId);
    expect(span.attributes).toContainEqual({ key: 'http.response.status_code', value: { intValue: '201' } });
  });

  it('disabled env → handler runs, zero fetches', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const handler = instrumentFetch(async () => new Response('ok'));
    await handler(new Request('https://x.test/'), { ...env, CORALOGIX_SEND_DATA_KEY: '' }, ctx as never);
    await Promise.all(tasks);
    expect(bodies).toHaveLength(0);
  });

  it('captures logger output as OTLP logs with trace correlation', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const handler = instrumentFetch(async () => {
      logger.info('inside request', { data: { userId: 'u1' } });
      return new Response('ok');
    });
    await handler(new Request('https://x.test/'), env, ctx as never);
    await Promise.all(tasks);
    const logsBody = bodies.find((b) => b.resourceLogs);
    const rec = logsBody.resourceLogs[0].scopeLogs[0].logRecords[0];
    expect(rec.body.stringValue).toBe('inside request');
    expect(rec.traceId).toMatch(/^[0-9a-f]{32}$/);
  });

  it('handler exception → ERROR span, rethrows', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const handler = instrumentFetch(async () => { throw new Error('kaboom'); });
    await expect(handler(new Request('https://x.test/'), env, ctx as never)).rejects.toThrow('kaboom');
    await Promise.all(tasks);
    expect(bodies[0].resourceSpans[0].scopeSpans[0].spans[0].status.code).toBe(2);
  });

  it('does not clobber a real recorded exception with the synthetic HTTP 5xx error', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const handler = instrumentFetch(async () => {
      activeSpan()?.recordException(new Error('real cause'));
      return new Response('boom', { status: 500 });
    });
    await handler(new Request('https://x.test/fail'), env, ctx as never);
    await Promise.all(tasks);
    const span = bodies[0].resourceSpans[0].scopeSpans[0].spans[0];
    expect(span.status.code).toBe(2);
    expect(span.attributes).toContainEqual({ key: 'error.message', value: { stringValue: 'real cause' } });
  });
});

describe('instrumentScheduled + queueMeta', () => {
  it('root span named after cron; queueMeta inside handler carries traceparent', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    let meta: ReturnType<typeof queueMeta> | undefined;
    const handler = instrumentScheduled(async () => { meta = queueMeta(); });
    await handler({ cron: '*/5 * * * *', scheduledTime: 0 }, env, ctx as never);
    await Promise.all(tasks);
    expect(meta!.traceparent).toBeDefined();
    expect(bodies[0].resourceSpans[0].scopeSpans[0].spans[0].name).toBe('cron */5 * * * *');
  });
});

describe('instrumentQueue + withQueueMessageSpan', () => {
  it('per-message CONSUMER span parented to envelope meta.traceparent', async () => {
    const bodies = captureExports();
    const { ctx, tasks } = makeCtx();
    const remote = newSpanContext(true);
    const handler = instrumentQueue(async (batch: any) => {
      for (const msg of batch.messages) {
        await withQueueMessageSpan(msg, async () => {});
      }
    });
    await handler(
      {
        queue: 'q',
        messages: [{
          id: 'm1', attempts: 1,
          body: { type: 'sample-job', payload: {}, meta: { traceparent: formatTraceparent(remote) } },
        }],
      } as never,
      env, ctx as never
    );
    await Promise.all(tasks);
    const spans = bodies[0].resourceSpans[0].scopeSpans[0].spans;
    const msgSpan = spans.find((s: any) => s.kind === 5);
    expect(msgSpan.traceId).toBe(remote.traceId);
    expect(msgSpan.parentSpanId).toBe(remote.spanId);
    expect(msgSpan.attributes).toContainEqual({ key: 'messaging.message.id', value: { stringValue: 'm1' } });
  });
});
