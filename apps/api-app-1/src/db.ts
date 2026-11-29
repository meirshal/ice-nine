/**
 * Prisma client factory for Workers + Hyperdrive.
 *
 * PER-REQUEST clients, not a module-scoped cache. This is Cloudflare's
 * documented best practice for Hyperdrive ("create a new database client on
 * every request instead of caching it in a global variable — Hyperdrive's
 * connection pooling already eliminates the connection startup overhead"),
 * and it removes the two failure modes a cached pool invites, both
 * live-caught during order-extraction preview verification:
 *   1. "Cannot perform I/O on behalf of a different request" — sockets
 *      created in one request context reused by another.
 *   2. Stale pooled sockets after the origin (Neon) suspends — the first
 *      query through the dead socket fails or hangs until the CF hang
 *      detector (~30s) fires.
 *
 * The real pooling happens in Hyperdrive, regionally, next to the database;
 * the Worker-side pool is a single short-lived connection per request with a
 * bounded connect timeout so failures surface as fast structured errors
 * (mapped to 503s by callers) instead of hangs.
 */

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@ice-nine/database';
import { Pool } from 'pg';
import type { Env } from './env';

/**
 * Run `fn` with a short-lived Prisma client. The pool is always ended in
 * `finally` (bounded — never waits more than 2s on in-flight teardown) so a
 * cancelled or failed request cannot poison later requests.
 */
export async function withDb<T>(
  env: Env,
  fn: (db: PrismaClient) => Promise<T>,
): Promise<T> {
  const pool = new Pool({
    connectionString: env.HYPERDRIVE.connectionString,
    max: 1,
    // Bound TCP/checkout waits so CF's hang detector (~30s) never fires.
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 5_000,
  });
  const adapter = new PrismaPg(pool);
  const client = new PrismaClient({
    adapter,
  } as unknown as ConstructorParameters<typeof PrismaClient>[0]);

  try {
    return await fn(client);
  } finally {
    try {
      await Promise.race([
        pool.end(),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
      ]);
    } catch {
      // ignore end() races with in-flight queries
    }
  }
}
