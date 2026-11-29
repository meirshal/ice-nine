/**
 * Upload + download routes backed by R2.
 *
 * - `POST /upload/sign` returns a short-lived presigned PUT URL the browser
 *   can use to upload directly to R2 (S3 API), bypassing this Worker. This
 *   is the recommended path for any non-trivial upload size.
 * - `POST /upload/:key` streams the request body into the R2 bucket bound at
 *   `env.BUCKET`. No multipart parsing — clients should send the raw body
 *   (the `Content-Type` is preserved via `httpMetadata`). Useful for small
 *   payloads where keeping a single round-trip matters more than memory.
 * - `GET /upload/:key` streams the object back. Returns 404 if the key is
 *   missing.
 *
 * Auth is required for all three. Every object is namespaced under the
 * authenticated user's CF Access `sub` (`users/<sub>/<key>`) so one user can
 * never read or overwrite another user's objects even though they share a
 * single bucket. The client cannot choose the bucket — the binding-backed
 * default bucket (`defaultBucketName`) is always used.
 *
 * R2 S3-API endpoint URL is
 * `https://<account-id>.r2.cloudflarestorage.com/<bucket>/<key>`; the bucket
 * name is `env.BUCKET.name` is not available at runtime — wrangler stamps
 * the bucket on the binding but doesn't expose the name, so we derive it
 * from the env vars in `wrangler.jsonc` via convention (the binding name +
 * env). For the template we accept the bucket name as a per-app convention
 * and derive it from `NODE_ENV`.
 */

import { Hono } from 'hono';
import { AwsClient } from 'aws4fetch';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth';
import type { AppEnv } from '../env';

export const uploadRoutes = new Hono<AppEnv>();

uploadRoutes.use('/upload/*', authMiddleware());

/**
 * Default presigned URL lifetime, in seconds. 15 minutes is short enough to
 * limit replay risk while still tolerating a slow client picking up the URL
 * from a queue.
 */
const DEFAULT_EXPIRES_IN = 15 * 60;
/** Hard cap on `expiresIn` to prevent absurd values from clients. */
const MAX_EXPIRES_IN = 60 * 60;

/**
 * Hard cap on a single direct upload through `POST /upload/:key`, in bytes.
 * 25 MB is generous for the small-payload single-round-trip path this route
 * is meant for; anything larger should go through the presigned URL flow
 * (`POST /upload/sign`) which uploads to R2 directly.
 */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const SignBodySchema = z.object({
  key: z.string().min(1).max(1024),
  expiresIn: z.number().int().positive().max(MAX_EXPIRES_IN).optional(),
});

/**
 * Default bucket name derived from `NODE_ENV`. Mirrors the convention used
 * in `wrangler.jsonc` so callers don't need to repeat the env-mapping logic.
 * This is the ONLY bucket callers may target — there is no client-supplied
 * override (that would let any authenticated user sign a PUT against an
 * arbitrary bucket).
 */
function defaultBucketName(env: AppEnv['Bindings']): string {
  const nodeEnv = env.NODE_ENV;
  // Production uses the `-prod` suffix; everything else maps through.
  const suffix = nodeEnv === 'production' ? 'prod' : nodeEnv;
  return `ice-nine-api-app-1-${suffix}`;
}

/**
 * Per-user object-key prefix. Every object a user writes or reads lives under
 * `users/<sub>/…`, so the shared bucket is partitioned by identity.
 */
function userPrefix(sub: string): string {
  return `users/${sub}/`;
}

/**
 * Validate and normalise a client-supplied object key. Rejects path
 * traversal (`..`), absolute / leading-slash keys, and empty keys so a
 * caller cannot escape their `users/<sub>/` prefix. Returns the sanitized
 * key on success or `null` on rejection (the caller maps that to a 400).
 */
function sanitizeKey(rawKey: string): string | null {
  if (typeof rawKey !== 'string') return null;
  const key = rawKey.trim();
  if (key.length === 0) return null;
  // No absolute / leading-slash keys.
  if (key.startsWith('/')) return null;
  // Backslashes are treated as separators by some clients — normalise and
  // reject so `..\` can't sneak past the segment check below.
  if (key.includes('\\')) return null;
  // Reject any `..` path segment (or a key that is exactly `..`).
  const segments = key.split('/');
  for (const seg of segments) {
    if (seg === '..') return null;
    // Empty interior segments (`a//b`) or a trailing slash are ambiguous.
    if (seg.length === 0) return null;
  }
  return key;
}

/** Build the fully-namespaced object key for the authenticated user. */
function namespacedKey(sub: string, sanitized: string): string {
  return `${userPrefix(sub)}${sanitized}`;
}

uploadRoutes.post('/upload/sign', async (c) => {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    return c.json({ error: 'invalid JSON body' }, 400);
  }

  const parsed = SignBodySchema.safeParse(raw);
  if (!parsed.success) {
    return c.json(
      { error: 'Validation failed', details: parsed.error.issues },
      400,
    );
  }

  const sanitized = sanitizeKey(parsed.data.key);
  if (!sanitized) {
    return c.json({ error: 'invalid key' }, 400);
  }

  const sub = c.get('user').sub;
  const objectKey = namespacedKey(sub, sanitized);

  const expiresIn = parsed.data.expiresIn ?? DEFAULT_EXPIRES_IN;
  // Bucket is server-chosen — never client-supplied.
  const bucket = defaultBucketName(c.env);
  const accountId = c.env.CLOUDFLARE_ACCOUNT_ID;
  if (!accountId) {
    return c.json({ error: 'CLOUDFLARE_ACCOUNT_ID not configured' }, 500);
  }
  if (!c.env.R2_ACCESS_KEY_ID || !c.env.R2_SECRET_ACCESS_KEY) {
    return c.json({ error: 'R2 access key not configured' }, 500);
  }

  // R2's S3-compatible endpoint. The signed URL is regional-agnostic
  // (R2 uses `auto`) but aws4fetch still requires a region for SigV4.
  //
  // Size cap on the presigned PUT: a SigV4 *query*-signed URL (signQuery)
  // cannot carry a `content-length-range` condition — that mechanism only
  // exists for browser POST policies (`presignedPost`), which aws4fetch does
  // not implement, and R2's S3 API does not enforce it for presigned PUTs
  // anyway. So the cap enforced on `POST /upload/:key` (MAX_UPLOAD_BYTES)
  // does NOT apply to objects uploaded via this presigned URL. If a hard cap
  // on the direct-to-R2 path is required, enforce it out-of-band (e.g. an R2
  // event notification / lifecycle check, or a bucket-level quota). This is a
  // known limitation — see the PR description.
  const endpoint = `https://${accountId}.r2.cloudflarestorage.com/${bucket}/${encodeURIComponent(objectKey)}`;
  const url = new URL(endpoint);
  url.searchParams.set('X-Amz-Expires', String(expiresIn));

  const client = new AwsClient({
    accessKeyId: c.env.R2_ACCESS_KEY_ID,
    secretAccessKey: c.env.R2_SECRET_ACCESS_KEY,
    service: 's3',
    region: 'auto',
  });

  const signed = await client.sign(
    new Request(url.toString(), { method: 'PUT' }),
    { aws: { signQuery: true } },
  );

  const expiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();
  return c.json({ url: signed.url, expiresAt });
});

uploadRoutes.post('/upload/:key', async (c) => {
  const rawKey = c.req.param('key');
  if (!rawKey) {
    return c.json({ error: 'missing key' }, 400);
  }

  const sanitized = sanitizeKey(rawKey);
  if (!sanitized) {
    return c.json({ error: 'invalid key' }, 400);
  }

  const rawBody = c.req.raw.body;
  if (!rawBody) {
    return c.json({ error: 'missing body' }, 400);
  }

  // Fast path: reject early when the client declared an oversized body.
  const contentLengthHeader = c.req.header('content-length');
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > MAX_UPLOAD_BYTES) {
      return c.json(
        { error: 'payload too large', maxBytes: MAX_UPLOAD_BYTES },
        413,
      );
    }
  }

  const sub = c.get('user').sub;
  const objectKey = namespacedKey(sub, sanitized);

  const contentType = c.req.header('content-type') ?? 'application/octet-stream';

  // Even with a trustworthy-looking Content-Length, enforce the cap while
  // streaming: a client can lie about (or omit) Content-Length. The counting
  // stream aborts the R2 write the moment the byte budget is exceeded, so an
  // oversized body never pins Worker memory or lands in the bucket.
  let bytesSeen = 0;
  let aborted = false;
  const capStream = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytesSeen += chunk.byteLength;
      if (bytesSeen > MAX_UPLOAD_BYTES) {
        aborted = true;
        controller.error(new Error('payload too large'));
        return;
      }
      controller.enqueue(chunk);
    },
  });

  const cappedBody = rawBody.pipeThrough(capStream);

  try {
    // R2's `put` accepts a ReadableStream — streaming is preferred over
    // `await c.req.arrayBuffer()` so large bodies don't pin Worker memory.
    await c.env.BUCKET.put(objectKey, cappedBody, {
      httpMetadata: { contentType },
    });
  } catch (err) {
    if (aborted) {
      // Best-effort cleanup: R2 may have persisted a partial object before
      // the stream errored. Deleting it keeps the bucket free of truncated
      // uploads. Ignore delete failures — the object is unreachable anyway
      // (it lives under the caller's own prefix).
      try {
        await c.env.BUCKET.delete(objectKey);
      } catch {
        // ignore
      }
      return c.json(
        { error: 'payload too large', maxBytes: MAX_UPLOAD_BYTES },
        413,
      );
    }
    throw err;
  }

  // Response shape unchanged: the caller keyed on the sanitized key they sent.
  return c.json({ uploaded: true, key: sanitized });
});

uploadRoutes.get('/upload/:key', async (c) => {
  const rawKey = c.req.param('key');
  if (!rawKey) {
    return c.json({ error: 'missing key' }, 400);
  }

  const sanitized = sanitizeKey(rawKey);
  if (!sanitized) {
    return c.json({ error: 'invalid key' }, 400);
  }

  // Ownership: only ever read from under the caller's own prefix. Because the
  // key is namespaced with the authenticated `sub`, a request for another
  // user's object resolves to a key this user never wrote → 404.
  const sub = c.get('user').sub;
  const objectKey = namespacedKey(sub, sanitized);

  const obj = await c.env.BUCKET.get(objectKey);
  if (!obj) {
    return c.json({ error: 'not found', key: sanitized }, 404);
  }

  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);

  return new Response(obj.body, { headers });
});
