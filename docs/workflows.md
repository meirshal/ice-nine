# Cloudflare Workflows — long-running async processing

Why this document exists: a downstream product built on this template migrated
its multi-stage pipeline from queue jobs to a Cloudflare Workflow after a
4-chunk transcription of an 81-minute recording walled at exactly 900 seconds,
was silently redelivered, and looped toward the DLQ. A fresh-eyes review of
that migration found several subtle correctness bugs; the rules below encode
them so the next pipeline gets them right on the first pass. The template's
runnable miniature of the pattern is
[`apps/worker-app-1/src/workflows/sample-pipeline.ts`](../apps/worker-app-1/src/workflows/sample-pipeline.ts)
(triggered by the `sample-pipeline` queue job).

## Wall-time limits

| Trigger | Wall-time cap |
| --- | --- |
| HTTP request (`fetch`) | Unlimited while the client stays connected |
| Cron trigger (`scheduled`) | **15 minutes (hard)** |
| Queue consumer (`queue`) | **15 minutes (hard)** per batch invocation |
| Durable Object alarm | **15 minutes (hard)** |
| **Workflow step (`step.do`)** | **Unlimited** — I/O-bound waits explicitly supported |

References: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/),
[Workflows](https://developers.cloudflare.com/workflows/).

Workflow steps additionally get durable per-step retries with configurable
backoff, and instances survive isolate evictions and redeploys — a completed
step is checkpointed and **never re-run**.

## Choosing the substrate

| Need | Use |
| --- | --- |
| Work finishes well inside 15 min, at-least-once is fine | Queue job (`defineJob` in worker-app-1) |
| Multi-step / long-running / retry-per-stage processing | **Workflow** (this doc) |
| Stateful coordination, WebSockets, per-entity serialization | Durable Object (see agent-1's Flue DOs) |
| Linux processes, `bash`, arbitrary binaries | Containers (`@cloudflare/sandbox`) |
| Agentic LLM loops | Flue on agent-1 — never hand-roll (see `apps/agent-1/README.md`) |

Queues and Workflows are not rivals: **queues stay the thin trigger layer**
(fan-in, backpressure, producer decoupling), Workflows do the long work.

## The eight rules

Each rule below was live-caught in production. The sample pipeline embodies
all of them with inline comments.

### 1. Queue consumers are triggers, not workhorses

A queue job that fronts long work is a one-line shim:

```ts
handler: async ({ payload, env }) => {
  const instance = await env.SAMPLE_PIPELINE.create({ params: payload });
  logger.info('workflow instance created', { data: { instanceId: instance.id } });
},
```

Never `await` pipeline work inside the consumer — the 15-minute wall kills it,
the message is silently redelivered, and the job loops toward the DLQ.

### 2. Split failure-prone work from durable checkpoints

A step that does "create DB row THEN long download" retries **from the top**
on a download failure; the retry re-enters the idempotency check, sees its own
half-finished row, and silently skips — a stuck-forever bug.

```ts
// TWO steps, on purpose:
const id = await step.do('create-record', CFG, () => createWithIdempotencyCheck());
if (id === null) return { skipped: 'already-done' };
await step.do('long-io', CFG, () => download(id)); // retries re-run ONLY this
```

### 3. Idempotency checks must be state-aware

Distinguish "already fully processed → skip" from "still at my stage →
resume". A boolean exists-check cannot tell the difference and turns every
crash-recovery into a skip.

```ts
if (existing) {
  if (existing.status === 'done') return null; // skip
  return existing.id;                          // resume
}
```

### 4. Advances must be conditional writes

```ts
const { count } = await db.record.updateMany({
  where: { id, status: { in: OWNED_STATES } }, // only MY stage may advance
  data: { status: nextStatus },
});
if (count === 0) return 'lost-race'; // another instance won — clean stop
```

Never regress a status another instance advanced. (With KV, emulate via a
status gate — see the sample's `long-io` step.)

### 5. A 'skipped' result must short-circuit the instance

The Workflow is the hand-off now. When a gate reports "already progressed",
`return` immediately — a stale duplicate instance must never fall through to
later (possibly gateless) steps and redo or corrupt finished work.

### 6. Failure marking is its own durable step

```ts
} catch (error) {
  try {
    await step.do('mark-failed', MARK_FAILED_CONFIG, () => markFailedStrict(...));
  } catch { /* original error is the one worth surfacing */ }
  throw error;
}
```

A best-effort write in the catch can be lost to a transient DB error or an
eviction, stranding the record in an *active* status with an errored instance.
Make the write **throw** on failure and give it its own retry config (harder
retries, short timeout — the write is tiny but must land).

### 7. Step returns are state; keep them small and honest

Step return values are persisted and must be serializable, ≤ 1 MiB — return
the byte count, not the body. Fan-out inside a step must be concurrency-capped
and stop pulling new work after the first failure: a step retry re-runs the
whole fan-out, and billed API calls add up.

### 8. wrangler config: repeat the workflows block per env

```jsonc
"workflows": [
  { "binding": "SAMPLE_PIPELINE", "name": "ice-nine-sample-pipeline", "class_name": "SamplePipeline" }
]
```

plus `export { SamplePipeline } from './workflows/sample-pipeline'` in the
Worker entry. Wrangler envs do **not** inherit: the block must be repeated in
every `env.<name>` block (with per-env names) **and** in the
`__preview_template` comment block with a `{{SLUG}}`-suffixed name, or preview
deploys ship without the binding.

## How to add a workflow to an app

1. Create `src/workflows/<name>.ts`: a `WorkflowEntrypoint<Env, Params>`
   subclass whose `run(event, step)` composes `step.do(...)` calls. Follow the
   eight rules; crib from
   `apps/worker-app-1/src/workflows/sample-pipeline.ts`.
2. Export the class from the Worker entry (`src/index.ts`).
3. Add the binding to `src/env.ts`: `MY_WORKFLOW: Workflow;`.
4. wrangler.jsonc: add `workflows: [{ binding, name, class_name }]` top-level,
   in **each** `env.<name>` block (per-env `name`), and in the
   `__preview_template` block with `<name>-{{SLUG}}`.
5. Trigger it from a one-line queue-job shim (`src/jobs/<name>.ts`, registered
   in `src/jobs/index.ts`) — or directly from an HTTP handler via
   `env.MY_WORKFLOW.create({ params })`.
6. Test the orchestration: stub `WorkflowEntrypoint` (mock
   `cloudflare:workers`), run `step.do` callbacks immediately, and assert step
   ordering, skip short-circuits, lost-race stops, and mark-failed on
   exhaustion — see `apps/worker-app-1/tests/sample-pipeline.test.ts`.
7. Verify: `pnpm --filter @ice-nine/<app> test && pnpm --filter
   @ice-nine/<app> type-check && pnpm --filter @ice-nine/<app> build`
   (the dry-run deploy validates the workflows config).

Operational notes:

- Inspect instances with `wrangler workflows instances list <name>` /
  `describe`; local `wrangler dev` runs Workflows in miniflare.
- Workflow instance ids can never be reused — deterministic-id dedupe schemes
  reject legitimate rapid retries; prefer state-gated idempotency (rules 3–5).
- These are **Cloudflare Workflows** (infrastructure pipelines). Flue
  workflows on agent-1 are a different, agent-level concept — see
  `apps/agent-1/README.md`.
