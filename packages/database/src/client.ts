/**
 * Workers-aware Prisma client builder.
 *
 * Uses the `pg` driver via `@prisma/adapter-pg` so Prisma can run on Cloudflare
 * Workers (where the native Rust query engine is unavailable). At runtime the
 * connection string should come from a Hyperdrive binding; for local dev /
 * scripts it falls back to `DATABASE_URL`.
 *
 * NOTE: In a Worker, create the client PER REQUEST — do NOT hoist it to
 * module scope. Cloudflare's Hyperdrive docs are explicit: cached clients
 * trip "Cannot perform I/O on behalf of a different request" and hold stale
 * sockets after the origin (e.g. Neon) suspends; Hyperdrive's own pooling
 * already absorbs the connection-setup cost. See `apps/api-app-1/src/db.ts`
 * (`withDb`) for the canonical request-scoped pattern.
 */

import { PrismaClient } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

/**
 * Subset of a Worker `Env` containing the database wiring this package needs.
 *
 * In production a `HYPERDRIVE` binding is configured in `wrangler.toml`; in
 * local dev / CI scripts the plain `DATABASE_URL` is used.
 */
export interface DbEnv {
  HYPERDRIVE?: { connectionString: string };
  DATABASE_URL?: string;
}

/**
 * Build a `PrismaClient` wired to the Hyperdrive connection string (or
 * `DATABASE_URL` fallback). The caller owns the lifecycle — call
 * `client.$disconnect()` only in non-Worker contexts (scripts/tests). In a
 * Worker, let the isolate's lifecycle reclaim the pool.
 */
export function createPrismaClient(env: DbEnv): PrismaClient {
  const connectionString = env.HYPERDRIVE?.connectionString ?? env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      'No database connection: set HYPERDRIVE binding or DATABASE_URL',
    );
  }

  // Bound connect waits so a suspended origin (Neon scale-to-zero) surfaces
  // as a fast error instead of a hang (CF hang detector fires at ~30s).
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 15_000 });
  const adapter = new PrismaPg(pool);
  return new PrismaClient({ adapter });
}
