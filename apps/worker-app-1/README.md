# @ice-nine/worker-app-1

Cloudflare Queues consumer Worker. Port of the AWS SQS `worker-app-1` from
`project-template`, preserving the `defineJob` pattern (Zod-validated
payloads, dispatch by `type`, structured logging) but adapted to the
Cloudflare Workers runtime.

## Layout

```
src/
  index.ts            # exports `{ queue }` -- main entrypoint
  env.ts              # Env type: bindings + vars + secrets
  define-job.ts       # JobDefinition factory (type / schema / handler)
  logger.ts           # re-export @ice-nine/common logger
  jobs/
    index.ts          # registry: jobs[], jobByType Map
    sample-job.ts     # logs + trivial Hyperdrive query
    process-document.ts # R2 read + KV write
    dispatch-followup.ts # producer chain via env.MAIN_QUEUE.sendBatch
tests/
  queue-handler.test.ts
wrangler.jsonc        # dev / staging / production env blocks
```

## Adding a new job

1. Create `src/jobs/<name>.ts`:
   ```ts
   import { z } from 'zod';
   import { defineJob } from '../define-job';

   export const myJob = defineJob({
     type: 'my-job',
     schema: z.object({ id: z.string() }),
     handler: async ({ payload, env, ctx }) => {
       /* ... */
     },
   });
   export default myJob;
   ```
2. Append it to the `jobs` array in `src/jobs/index.ts`.
3. To enqueue from any producer (this worker, API Worker, scheduler):
   ```ts
   await env.MAIN_QUEUE.send({ type: 'my-job', payload: { id: '...' } });
   ```

## Bindings (declared in `wrangler.jsonc`)

| Binding      | Type             | Notes                                              |
|--------------|------------------|----------------------------------------------------|
| `HYPERDRIVE` | Hyperdrive       | Pooled Postgres connection string for Prisma       |
| `BUCKET`     | R2Bucket         | Object storage for large payloads                  |
| `KV`         | KVNamespace      | Low-latency state (e.g. processing metadata)       |
| `MAIN_QUEUE` | Queue (producer) | Bound so jobs can chain by enqueuing follow-ups    |
| consumer     | n/a              | `queues.consumers[]` block reads the same queue    |

## Retry / DLQ semantics

- Envelope-shape errors and Zod payload validation failures are **acked
  immediately** (poison messages -- retry won't fix them).
- Handler-thrown errors call `msg.retry({ delaySeconds })` with exponential
  backoff (`Math.min(900, 30 * 2 ** attempts)`).
- After `max_retries: 3` the runtime routes the message to
  `ice-nine-dlq-<env>` (configured in `wrangler.jsonc`).

## Constraints

1. **15-min wall time per batch invocation.** Jobs that need longer must
   be split into continuation messages onto the same queue.
2. **128 KB max message size.** Large payloads -> upload to R2, enqueue the
   key. See `process-document.ts` for the pattern.
3. **No interactive shell.** Debug via `wrangler tail` and
   `wrangler dev --remote`.

## Local dev

```bash
pnpm --filter @ice-nine/worker-app-1 dev
# Produce a test message from another terminal:
curl -X POST 'http://localhost:8787/cdn-cgi/mf/queue/ice-nine-main-dev' \
  -H 'Content-Type: application/json' \
  -d '{"messages":[{"body":{"type":"sample-job","payload":{"message":"hi"}}}]}'
```

## Verification

```bash
pnpm --filter @ice-nine/worker-app-1 type-check
pnpm --filter @ice-nine/worker-app-1 test
pnpm --filter @ice-nine/worker-app-1 exec wrangler deploy --dry-run --outdir dist
```
