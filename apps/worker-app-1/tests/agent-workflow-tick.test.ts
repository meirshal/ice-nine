import { describe, expect, it, vi } from 'vitest';
import { agentWorkflowTick } from '../src/jobs/agent-workflow-tick';
import type { Env } from '../src/env';

function makeEnv(overrides: Partial<Env> = {}) {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ status: 'accepted', runId: 'r1' }), { status: 202 }));
  const env = { AGENT_1: { fetch } as unknown as Fetcher, ...overrides } as unknown as Env;
  return { env, fetch };
}

const payload = { workflow: 'periodic-summary', input: { trigger: 'cron', payload: {} }, cron: '0 9 * * *' };
const ctx = {} as ExecutionContext;

describe('agent-workflow-tick', () => {
  it('sends the internal token to agent-1', async () => {
    const { env, fetch } = makeEnv({ INTERNAL_TRIGGER_TOKEN: 'tok' });
    await agentWorkflowTick.handler({ payload, env, ctx } as never);
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('http://localhost/agent/workflows/periodic-summary');
    expect((init.headers as Record<string, string>)['x-internal-token']).toBe('tok');
  });

  it('skips (acks) instead of calling agent-1 when the token is unset', async () => {
    const { env, fetch } = makeEnv();
    await expect(agentWorkflowTick.handler({ payload, env, ctx } as never)).resolves.toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('throws (so the queue retries) when agent-1 rejects', async () => {
    const { env, fetch } = makeEnv({ INTERNAL_TRIGGER_TOKEN: 'tok' });
    fetch.mockResolvedValueOnce(new Response('{"error":"unauthorized"}', { status: 401 }));
    await expect(agentWorkflowTick.handler({ payload, env, ctx } as never)).rejects.toThrow(/401/);
  });
});
