import { describe, expect, it, vi, afterEach } from 'vitest';
import worker from '../src/index';
import type { Env } from '../src/env';

/**
 * Minimal in-memory R2 bucket stand-in. Records `put` keys and serves them
 * back from `get`, so we can assert on the exact object key the route used
 * (namespacing) and simulate cross-user isolation.
 */
function makeFakeBucket() {
  const store = new Map<string, Uint8Array>();
  const putKeys: string[] = [];
  const bucket = {
    async put(key: string, body: unknown) {
      putKeys.push(key);
      // Drain a ReadableStream body so a byte-counting cap can trip.
      if (body && typeof (body as ReadableStream).getReader === 'function') {
        const reader = (body as ReadableStream<Uint8Array>).getReader();
        const chunks: Uint8Array[] = [];
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) chunks.push(value);
        }
        const total = chunks.reduce((n, ch) => n + ch.byteLength, 0);
        store.set(key, new Uint8Array(total));
      } else {
        store.set(key, new Uint8Array(0));
      }
      return { key };
    },
    async get(key: string) {
      if (!store.has(key)) return null;
      const data = store.get(key)!;
      return {
        body: new Response(data).body,
        httpEtag: '"fake-etag"',
        writeHttpMetadata(_headers: Headers) {
          /* no-op */
        },
      };
    },
    async delete(key: string) {
      store.delete(key);
    },
  };
  return { bucket: bucket as unknown as R2Bucket, putKeys, store };
}

function makeEnv(bucket: R2Bucket): Env {
  return {
    HYPERDRIVE: { connectionString: 'postgresql://app:app@localhost:5432/app' } as unknown as Hyperdrive,
    BUCKET: bucket,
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

/** Mock jose.jwtVerify so auth passes with the given `sub`. */
async function mockAuth(sub: string) {
  const jose = await import('jose');
  vi.spyOn(jose, 'jwtVerify').mockResolvedValue({
    payload: {
      sub,
      email: `${sub}@example.com`,
      aud: 'test-aud',
      iss: 'https://test-team.cloudflareaccess.com',
    },
    protectedHeader: { alg: 'RS256' },
    key: {} as never,
  } as never);
}

const authHeaders = { 'cf-access-jwt-assertion': 'mock.jwt.token' };

describe('upload routes — per-user authz + bucket + size cap', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('POST /upload/sign ignores a client-supplied bucket override', async () => {
    await mockAuth('alice');
    const { bucket } = makeFakeBucket();
    const req = new Request('http://localhost/upload/sign', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'photo.png', bucket: 'attacker-bucket' }),
    });
    const res = await worker.fetch(req, makeEnv(bucket), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { url: string };
    // The signed URL must target the server-default bucket, never the
    // client-supplied one, and the key must be namespaced under the user.
    expect(body.url).toContain('/ice-nine-api-app-1-test/');
    expect(body.url).not.toContain('attacker-bucket');
    expect(body.url).toContain(encodeURIComponent('users/alice/photo.png'));
  });

  it('POST /upload/:key namespaces the object key under users/<sub>/', async () => {
    await mockAuth('alice');
    const { bucket, putKeys } = makeFakeBucket();
    const req = new Request('http://localhost/upload/report.txt', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'text/plain', 'content-length': '5' },
      body: 'hello',
    });
    const res = await worker.fetch(req, makeEnv(bucket), ctx);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { uploaded: boolean; key: string };
    expect(body).toEqual({ uploaded: true, key: 'report.txt' });
    expect(putKeys).toEqual(['users/alice/report.txt']);
  });

  it('rejects a path-traversal key with 400', async () => {
    await mockAuth('alice');
    const { bucket, putKeys } = makeFakeBucket();
    const req = new Request('http://localhost/upload/..%2F..%2Fetc%2Fpasswd', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'text/plain', 'content-length': '3' },
      body: 'x',
    });
    const res = await worker.fetch(req, makeEnv(bucket), ctx);
    expect(res.status).toBe(400);
    expect(putKeys).toEqual([]);
  });

  it('rejects an absolute / leading-slash key on sign with 400', async () => {
    await mockAuth('alice');
    const { bucket } = makeFakeBucket();
    const req = new Request('http://localhost/upload/sign', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/json' },
      body: JSON.stringify({ key: '/etc/passwd' }),
    });
    const res = await worker.fetch(req, makeEnv(bucket), ctx);
    expect(res.status).toBe(400);
  });

  it('denies GET for another user’s object (404)', async () => {
    // Alice uploads.
    await mockAuth('alice');
    const { bucket } = makeFakeBucket();
    const env = makeEnv(bucket);
    const putReq = new Request('http://localhost/upload/secret.txt', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'text/plain', 'content-length': '6' },
      body: 'secret',
    });
    expect((await worker.fetch(putReq, env, ctx)).status).toBe(200);

    // Alice can read her own object.
    const aliceGet = new Request('http://localhost/upload/secret.txt', { headers: authHeaders });
    expect((await worker.fetch(aliceGet, env, ctx)).status).toBe(200);

    // Bob cannot — same key resolves under users/bob/ and 404s.
    vi.restoreAllMocks();
    await mockAuth('bob');
    const bobGet = new Request('http://localhost/upload/secret.txt', { headers: authHeaders });
    const res = await worker.fetch(bobGet, env, ctx);
    expect(res.status).toBe(404);
  });

  it('rejects an over-cap Content-Length with 413', async () => {
    await mockAuth('alice');
    const { bucket, putKeys } = makeFakeBucket();
    const tooBig = String(26 * 1024 * 1024); // > 25 MB cap
    const req = new Request('http://localhost/upload/big.bin', {
      method: 'POST',
      headers: { ...authHeaders, 'content-type': 'application/octet-stream', 'content-length': tooBig },
      body: 'x',
    });
    const res = await worker.fetch(req, makeEnv(bucket), ctx);
    expect(res.status).toBe(413);
    // Rejected before any write.
    expect(putKeys).toEqual([]);
  });
});
