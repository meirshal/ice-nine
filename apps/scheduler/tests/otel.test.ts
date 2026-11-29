import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

describe('otel wiring', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('cron tick emits heartbeat gauge and stamps envelope meta', async () => {
    const sent: unknown[] = [];
    const exported: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        exported.push(JSON.parse(init.body as string));
        return new Response('{}');
      })
    );

    const env: Env = {
      NODE_ENV: 'test',
      BYPASS_CRONS: 'false',
      MAIN_QUEUE: { send: async (m: unknown) => { sent.push(m); }, sendBatch: async () => undefined } as unknown as Queue<unknown>,
      CORALOGIX_SEND_DATA_KEY: 'k',
      CORALOGIX_DOMAIN: 'eu2.coralogix.com',
      OTEL_SERVICE_NAME: 'scheduler',
    };

    const tasks: Promise<unknown>[] = [];
    const ctx = {
      waitUntil: (p: Promise<unknown>) => tasks.push(p),
      passThroughOnException: () => undefined,
    } as unknown as ExecutionContext;

    await worker.scheduled!(
      { cron: '0 9 * * *', scheduledTime: Date.now(), noRetry: () => undefined } as unknown as ScheduledController,
      env,
      ctx
    );
    await Promise.all(tasks);

    const envelope = sent.find(
      (m) => (m as { type?: string }).type === 'agent-workflow-tick'
    ) as { meta?: { traceparent?: string } } | undefined;
    expect(envelope?.meta?.traceparent).toMatch(/^00-/);

    const metrics = exported.find((b) => b.resourceMetrics) as
      | { resourceMetrics: Array<{ scopeMetrics: Array<{ metrics: Array<{ name: string }> }> }> }
      | undefined;
    expect(metrics?.resourceMetrics[0]?.scopeMetrics[0]?.metrics[0]?.name).toBe('cron.heartbeat');
  });
});
