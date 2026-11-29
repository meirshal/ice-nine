/**
 * Public surface of `@ice-nine/database`.
 *
 * Consumers should import:
 *   - `createPrismaClient(env)` — Workers-aware factory (preferred)
 *   - `PrismaClient` — the Prisma client class (for typing parameters etc.)
 *   - Model types — `User`, `Prisma`, etc. re-exported from `@prisma/client`
 */

export { createPrismaClient } from './client';
export type { DbEnv } from './client';

// Re-export the generated Prisma client + namespace so consumers don't need
// a direct dependency on `@prisma/client`. Model types are reached via the
// `Prisma` namespace, e.g. `Prisma.UserGetPayload<{}>` or
// `Prisma.UserCreateInput`. Prisma 6 no longer exports flat model type names
// from `@prisma/client` itself.
export { PrismaClient, Prisma } from '@prisma/client';
