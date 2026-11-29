import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

function makeEnv(queueSpy: ReturnType<typeof vi.fn>): Env {
  return {
    HYPERDRIVE: { connectionString: 'postgresql://app:app@localhost:5432/app' } as unknown as Hyperdrive,
    BUCKET: {} as unknown as R2Bucket,
    MAIN_QUEUE: {
      send: queueSpy,
      sendBatch: async () => undefined,
    } as unknown as Queue,
    KV: {} as unknown as KVNamespace,
    CF_ACCESS_TEAM: 'test-team',
    CF_ACCESS_AUD: 'test-aud',
    NODE_ENV: 'test',
    DESCOPE_PROJECT_ID: 'test-project',
    CLOUDFLARE_ACCOUNT_ID: 'test-account',
    R2_ACCESS_KEY_ID: 'test-r2-key',
    R2_SECRET_ACCESS_KEY: 'test-r2-secret',
  };
}

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

describe('POST /workflow/dispatch', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('calls MAIN_QUEUE.send with the envelope shape', async () => {
    // Mock JWT verification so auth passes.
    const jose = await import('jose');
    vi.spyOn(jose, 'jwtVerify').mockResolvedValue({
      payload: {
        sub: 'cf-user-123',
        email: 'alice@example.com',
        aud: 'test-aud',
        iss: 'https://test-team.cloudflareaccess.com',
      },
      protectedHeader: { alg: 'RS256' },
      key: {} as never,
    } as never);

    const sendSpy = vi.fn().mockResolvedValue(undefined);

    const req = new Request('http://localhost/workflow/dispatch', {
      method: 'POST',
      headers: {
        'cf-access-jwt-assertion': 'mock.jwt.token',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ payload: { foo: 'bar' } }),
    });

    const res = await worker.fetch(req, makeEnv(sendSpy), ctx);

    expect(res.status).toBe(200);
    expect(sendSpy).toHaveBeenCalledTimes(1);
    const envelope = sendSpy.mock.calls[0]![0] as {
      type: string;
      payload: unknown;
      meta?: { traceparent?: string; enqueuedAt?: string };
    };
    expect(envelope.type).toBe('sample-job');
    expect(envelope.payload).toEqual({ foo: 'bar' });
    expect(envelope.meta?.enqueuedAt).toBeDefined();

    const body = (await res.json()) as { enqueued: boolean; type: string };
    expect(body.enqueued).toBe(true);
    expect(body.type).toBe('sample-job');
  });

  it('returns 401 without auth', async () => {
    const sendSpy = vi.fn();
    const req = new Request('http://localhost/workflow/dispatch', {
      method: 'POST',
      body: '{}',
    });
    const res = await worker.fetch(req, makeEnv(sendSpy), ctx);
    expect(res.status).toBe(401);
    expect(sendSpy).not.toHaveBeenCalled();
  });
});
