# @ice-nine/database

Shared Prisma schema and Workers-aware Postgres client. Consumed by `api-app-1`, `worker-app-1`, and any other app that talks to Postgres.

Runtime target: **Cloudflare Workers via Hyperdrive in front of Neon**. Migrations run from GitHub Actions (Node 20), never from inside a Worker.

## Architecture

- **Schema**: `prisma/schema.prisma` is the single source of truth. The Prisma generator runs with `previewFeatures = ["driverAdapters"]` so the client can be paired with a JS-land driver instead of the Rust query engine (Workers can't load the engine binary).
- **Runtime client**: `src/client.ts` exports `createPrismaClient(env)`, which wires `@prisma/client` to a `pg` `Pool` via `@prisma/adapter-pg`. The connection string comes from a Hyperdrive binding (`env.HYPERDRIVE.connectionString`) at runtime, or `DATABASE_URL` for local/scripts.
- **Migrations**: run from GitHub Actions Node runners against a direct Neon branch URL. Hyperdrive is **not** used for migrations — it pools/caches and breaks transactional DDL semantics that `prisma migrate deploy` relies on.

## Scripts

| Command | Description |
|---|---|
| `pnpm generate` | Generate the Prisma client into `generated/prisma-client` |
| `pnpm build` | Compile TypeScript (`src/`) to `dist/` |
| `pnpm type-check` | `tsc --noEmit` |
| `pnpm migrate` | Wrapper around `prisma migrate deploy` (uses `tsx`; logs the redacted URL) |
| `pnpm migrate:deploy` | Raw `prisma migrate deploy` (requires `DATABASE_URL`) |
| `pnpm migrate:dev` | Create + apply a migration in dev |
| `pnpm migrate:status` | Check pending migrations |
| `pnpm migrate:reset` | Reset the database |
| `pnpm db:studio` | Open Prisma Studio |
| `pnpm neon:branch:create -- --pr <N>` | Create a Neon preview branch `preview-pr-<N>` and print its connection URL |
| `pnpm neon:branch:delete -- --pr <N>` | Delete the Neon preview branch for PR `<N>` |
| `pnpm neon:branch:get-url -- --pr <N>` | Print the connection URL for an existing branch |

## Migration lifecycle

| Stage | Where it runs | DB URL source | Notes |
|---|---|---|---|
| Local dev | Developer laptop | `DATABASE_URL` pointing at `docker-compose` Postgres (or a personal Neon dev branch) | `pnpm migrate:dev --name <change>` |
| Per-PR preview | GitHub Actions Node 20 runner | Output of `pnpm neon:branch:create -- --pr $PR_NUMBER` | Branch is created from the `main` branch's Neon HEAD, then `pnpm migrate:deploy` applies the PR's schema |
| Dev / staging | GitHub Actions on push to `main` / staging release | `DATABASE_URL` secret pointing at the env's Neon branch | `pnpm migrate:deploy` |
| Production | GitHub Actions, manually approved environment | `DATABASE_URL` secret pointing at the prod Neon branch | `pnpm migrate:deploy` |

**Hyperdrive is not used for migrations.** Hyperdrive caches/pools at the edge, which is great for Worker traffic but unsuitable for the transactional DDL that `prisma migrate deploy` issues. Migrations always connect directly to the Neon endpoint (the URL `neon-branch get-url` returns).

## Adding a model

1. Edit `prisma/schema.prisma`
2. Run `pnpm migrate:dev --name describe-your-change` (creates + applies the migration locally)
3. Run `pnpm generate` to regenerate the client
4. Commit `prisma/schema.prisma` AND the new `prisma/migrations/*` directory

## Conventions

```prisma
model MyModel {
  id        String   @id @default(uuid()) @db.Uuid
  name      String   @db.VarChar(255)
  data      Json?    @db.JsonB
  createdAt DateTime @default(now()) @map("created_at") @db.Timestamptz()
  updatedAt DateTime @updatedAt @map("updated_at") @db.Timestamptz()

  @@map("my_models")
}
```

- Table names: `@@map("snake_case_plural")`
- Column names: `@map("snake_case")`
- UUIDs: `@id @default(uuid()) @db.Uuid`
- Timestamps: `@db.Timestamptz()` with `@map`

## Usage in apps

```typescript
import { createPrismaClient, type DbEnv } from '@ice-nine/database';

// In a Worker — hoist to module scope and reuse across requests in the isolate.
let prisma: ReturnType<typeof createPrismaClient> | undefined;

export default {
  async fetch(req: Request, env: DbEnv & Record<string, unknown>) {
    prisma ??= createPrismaClient(env);
    const users = await prisma.user.findMany();
    return Response.json(users);
  },
};
```

For Node scripts (seed, one-off migrations), pass `{ DATABASE_URL: process.env.DATABASE_URL }`.
