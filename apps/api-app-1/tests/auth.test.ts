import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

function makeEnv(): Env {
  return {
    HYPERDRIVE: { connectionString: 'postgresql://app:app@localhost:5432/app' } as unknown as Hyperdrive,
    BUCKET: {} as unknown as R2Bucket,
    MAIN_QUEUE: { send: async () => undefined, sendBatch: async () => undefined } as unknown as Queue,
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

describe('CF Access auth middleware', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns 401 when no JWT is provided', async () => {
    const req = new Request('http://localhost/profile');
    const res = await worker.fetch(req, makeEnv(), ctx);
    expect(res.status).toBe(401);
  });

  it('returns 401 when JWT verification fails', async () => {
    const req = new Request('http://localhost/profile', {
      headers: { 'cf-access-jwt-assertion': 'not-a-real-jwt' },
    });
    const res = await worker.fetch(req, makeEnv(), ctx);
    expect(res.status).toBe(401);
  });

  it('accepts a request when JWT verification is mocked', async () => {
    // Mock jose.jwtVerify so we don't need a real CF Access JWKS.
    const jose = await import('jose');
    vi.spyOn(jose, 'jwtVerify').mockResolvedValue({
      payload: {
        sub: 'cf-user-123',
        email: 'alice@example.com',
        aud: 'test-aud',
        iss: 'https://test-team.cloudflareaccess.com',
        custom: { groups: ['app-users'] },
      },
      protectedHeader: { alg: 'RS256' },
      key: {} as never,
    } as never);

    // We also need to bypass the DB lookup, since Hyperdrive isn't available
    // in unit tests. Mock the prisma client factory to throw, which the route
    // catches and continues with dbUser: null.
    const dbMod = await import('../src/db');
    vi.spyOn(dbMod, 'withDb').mockImplementation(() => {
      throw new Error('db unavailable in unit test');
    });

    const req = new Request('http://localhost/profile', {
      headers: { 'cf-access-jwt-assertion': 'mock.jwt.token' },
    });
    const res = await worker.fetch(req, makeEnv(), ctx);

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      identity: { sub: string; email: string; groups: string[] };
      dbUser: unknown;
    };
    expect(body.identity.sub).toBe('cf-user-123');
    expect(body.identity.email).toBe('alice@example.com');
    expect(body.identity.groups).toEqual(['app-users']);
    expect(body.dbUser).toBeNull();
  });
});
