# @ice-nine/api-app-1

Hono v4 API on Cloudflare Workers. Port of the AWS `apps/api-app-1` Node
service to a pure Worker that uses CF-native primitives instead of
`@hono/node-server` + RDS + SQS + S3 + Cognito.

## Stack

- Hono v4 (`app.fetch` exported directly to the Worker runtime)
- Auth: Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) verified with `jose`
- DB: Prisma + `@prisma/adapter-pg` against `env.HYPERDRIVE`
- Queue producer: `env.MAIN_QUEUE.send(...)`
- Object storage: `env.BUCKET` (R2)
- Cache / coordination: `env.KV`

## Dev

```
pnpm --filter @ice-nine/api-app-1 dev          # wrangler dev on :8000
pnpm --filter @ice-nine/api-app-1 type-check
pnpm --filter @ice-nine/api-app-1 test
pnpm --filter @ice-nine/api-app-1 build         # wrangler deploy --dry-run
```

For local secrets, copy `.dev.vars.example` to `.dev.vars` and fill in.
Non-secret env vars (`CF_ACCESS_TEAM`, `CF_ACCESS_AUD`, `NODE_ENV`) live in
`wrangler.jsonc`.

## Bindings (declared in `wrangler.jsonc`)

| Binding       | Type             | Purpose                                          |
| ------------- | ---------------- | ------------------------------------------------ |
| `HYPERDRIVE`  | Hyperdrive       | Pooled Postgres connection string for Prisma     |
| `BUCKET`      | R2Bucket         | User uploads + signed PUT/GET URL issuance       |
| `KV`          | KVNamespace      | Low-latency cache / coordination                 |
| `MAIN_QUEUE`  | Queue (producer) | Enqueues work for `worker-app-1` consumer        |

## Routes

| Path                  | Auth     | Purpose                                                   |
| --------------------- | -------- | --------------------------------------------------------- |
| `GET /health`         | public   | Liveness probe (returns `{ status, env, timestamp }`).    |
| `GET /profile`        | required | Returns the verified CF Access identity.                  |
| `POST /workflow/...`  | required | Workflow examples (Prisma + queue producer).              |
| `POST /upload/...`    | required | Issues presigned R2 PUT URLs via `aws4fetch`.             |
| `POST /support/...`   | required | Support ticket endpoints (logged + enqueued).             |

## Reference

- System architecture: [`docs/architecture.md`](../../docs/architecture.md)
