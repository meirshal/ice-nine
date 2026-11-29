/**
 * Tests for the chat agent's Flue gates (`route` / `websocket` in
 * `src/agents/chat.ts`) — the instance-id ↔ identity binding.
 *
 * The gates are Hono middleware `(c, next)`. We drive them with a minimal
 * stub context exposing what the gate reads (`c.env`, `c.req.raw`,
 * `c.req.param('id')`, `c.json`) and a spy `next`. `verifyAccess` is mocked at
 * the module boundary so we control the verified `sub` without a real JWKS.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/connectors/cloudflare-shell', () => ({
  getDefaultWorkspace: () => ({ __mock: 'workspace' }),
  getShellSandbox: () => ({ __mock: 'sandbox' }),
}));

const { verifyAccess } = vi.hoisted(() => ({ verifyAccess: vi.fn() }));
vi.mock('../src/lib/access', async () => {
  const actual = await vi.importActual<typeof import('../src/lib/access')>(
    '../src/lib/access',
  );
  return { ...actual, verifyAccess };
});

import { route, websocket } from '../src/agents/chat';
import { principalKeyFromSub } from '../src/lib/access';

type JsonBody = { error?: string };

function makeCtx(instanceId: string) {
  let status = 200;
  let body: JsonBody = {};
  return {
    status: () => status,
    body: () => body,
    ctx: {
      env: { CF_ACCESS_TEAM: 'team', CF_ACCESS_AUD: 'aud' },
      req: {
        raw: new Request('http://internal/agent/agents/chat/x'),
        param: (name: string) => (name === 'id' ? instanceId : undefined),
      },
      json: (b: JsonBody, s: number) => {
        body = b;
        status = s;
        return new Response(JSON.stringify(b), { status: s });
      },
    },
  };
}

const ALICE = principalKeyFromSub('alice-sub');

afterEach(() => {
  vi.clearAllMocks();
});

describe.each([
  ['route', route],
  ['websocket', websocket],
] as const)('chat %s gate', (_label, gate) => {
  it('401s when the JWT is missing / invalid', async () => {
    verifyAccess.mockResolvedValue(null);
    const c = makeCtx(`${ALICE}__main`);
    const next = vi.fn();
    await gate(c.ctx as never, next as never);
    expect(c.status()).toBe(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('calls next() when the JWT is valid and the instance id matches the caller', async () => {
    verifyAccess.mockResolvedValue({ sub: 'alice-sub' });
    const c = makeCtx(`${ALICE}__main`);
    const next = vi.fn().mockResolvedValue(undefined);
    await gate(c.ctx as never, next as never);
    expect(next).toHaveBeenCalledTimes(1);
    expect(c.status()).toBe(200);
  });

  it('403s when the instance id belongs to a different principal (IDOR)', async () => {
    verifyAccess.mockResolvedValue({ sub: 'alice-sub' });
    const attacker = principalKeyFromSub('mallory-sub');
    const c = makeCtx(`${attacker}__main`);
    const next = vi.fn();
    await gate(c.ctx as never, next as never);
    expect(c.status()).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });
});
