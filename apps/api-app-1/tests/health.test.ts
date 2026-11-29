import { describe, expect, it } from 'vitest';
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

describe('GET /health', () => {
  it('returns 200 with status ok', async () => {
    const req = new Request('http://localhost/health');
    const res = await worker.fetch(req, makeEnv(), ctx);

    expect(res.status).toBe(200);

    const body = (await res.json()) as { status: string; env: string };
    expect(body.status).toBe('ok');
    expect(body.env).toBe('test');
  });

  it('does not require auth', async () => {
    const req = new Request('http://localhost/health', {
      headers: { 'cf-access-jwt-assertion': '' },
    });
    const res = await worker.fetch(req, makeEnv(), ctx);
    expect(res.status).toBe(200);
  });
});
