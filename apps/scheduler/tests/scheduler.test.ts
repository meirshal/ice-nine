import { describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

function makeEnv(overrides: Partial<Env> = {}): Env {
  return {
    NODE_ENV: 'test',
    BYPASS_CRONS: 'false',
    MAIN_QUEUE: { send: vi.fn(), sendBatch: vi.fn() } as unknown as Queue<unknown>,
    ...overrides,
  };
}

function makeCtx(): ExecutionContext {
  return { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
}

function makeController(cron: string): ScheduledController {
  return { cron, scheduledTime: Date.now(), noRetry: () => undefined } as unknown as ScheduledController;
}

describe('scheduler', () => {
  it('dispatches all jobs registered at 0 9 * * *', async () => {
    const env = makeEnv();
    await worker.scheduled!(makeController('0 9 * * *'), env, makeCtx());
    const send = env.MAIN_QUEUE.send as unknown as ReturnType<typeof vi.fn>;
    const types = send.mock.calls.map((c: unknown[]) => (c[0] as { type: string }).type);
    expect(types).toContain('daily-report');
    expect(types).toContain('agent-workflow-tick');
  });
});

describe('scheduler bypass', () => {
  it('skips dispatch when BYPASS_CRONS=true', async () => {
    const env = makeEnv({ BYPASS_CRONS: 'true' });
    await worker.scheduled!(makeController('0 9 * * *'), env, makeCtx());
    const send = env.MAIN_QUEUE.send as unknown as ReturnType<typeof vi.fn>;
    expect(send).not.toHaveBeenCalled();
  });
  it('skips dispatch for unknown cron', async () => {
    const env = makeEnv();
    await worker.scheduled!(makeController('1 1 1 1 1'), env, makeCtx());
    const send = env.MAIN_QUEUE.send as unknown as ReturnType<typeof vi.fn>;
    expect(send).not.toHaveBeenCalled();
  });
});
