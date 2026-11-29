# Cost monitoring

Per-solution cloud spend + per-item unit economics, surfaced in Coralogix
over the existing `@ice-nine/otel` pipeline. Implemented by
`packages/cost` + the scheduler's daily `cost-collect` cron.

## Why this isn't just "execution time"

The stack is only ~60% pay-per-execution. Workers requests/CPU, queue/KV/R2
operations bill per use — but containers bill **while up** (including
`sleepAfter` idle time), Durable Objects bill active duration, storage bills
by the GB-month, and plans carry base fees. The dominant *variable* cost in
AI solutions is the AI APIs themselves (one 81-min meeting ≈ $1.90 of
transcription+summarization vs cents of infra).

## Architecture

```
scheduler cron `30 5 * * *` (cost-collect, per solution)
  └─ Cloudflare GraphQL Analytics  → usage × published unit rates → USD (approx.)
        ↓ emitGauge (@ice-nine/otel, flushed via ctx.waitUntil)
     Coralogix: cost.provider.usd / cost.provider.usage
apps (anywhere a per-item AI cost is computed)
  └─ emitItemCost(...) → cost.ai.usd            ← THE AI-spend source
GenAI tracing (agent-1 observability, already shipping)
  └─ gen_ai.usage.cost_total on every turn span ← AI drill-down/backup source
```

### Why AI provider cost APIs are NOT collected (yet)

All solutions currently share OpenAI/Anthropic keys inside one project /
workspace, so the providers' org cost APIs cannot attribute spend per
solution — grouped data can't split what the keys don't separate. (Anthropic
additionally gates its Admin API — cost reports included — to team
organizations; unavailable on individual orgs.) Until per-solution
credentials exist (see the key-provisioning ticket), AI spend comes from the
sources that know their solution intrinsically:

- `cost.ai.usd` via `emitItemCost` — exact per-item cost from app code
  (meetsum: the same number persisted to `Meeting.costUsd`);
- `gen_ai.usage.cost_total` — already on every GenAI turn span from the
  agent observability layer (pi-ai's cache-aware figure).

The removed provider collectors live in git history;
reintroduce them as a monthly reconciliation layer once credentials are
per-solution.

### Design rules

1. **One collector per solution, scoped to its own resources.** All
   solutions share one Cloudflare account; an account-wide collector in each
   repo would double-count. The collector keeps only rows whose resource
   names match the solution's prefixes (`ice-nine-*`).
2. **Every metric carries `solution` + `env`.** `env` is derived from name
   suffixes (`-dev`/`-staging`/`-prod`; other in-scope names → `preview`;
   solutions with unsuffixed prod names — e.g. a prod+preview-only topology — list exact `prodNames`).
3. **Missing credential = silent skip** (same no-op rule as otel);
   **one dataset failing never blocks the others**.
4. **Cloudflare dollars are approximate** (usage × published rates, no
   included-allowance netting, no base fees). Raw usage is emitted alongside
   (`cost.provider.usage`) so dashboards survive a stale price constant.

## Metrics

| Metric | Attributes | Source |
| --- | --- | --- |
| `cost.provider.usd` | `solution`, `env`, `provider`, `product` | daily collector (Cloudflare) |
| `cost.provider.usage` | + `unit` | daily collector (raw units, incl. usd-less rows like workflow runs) |
| `cost.ai.usd` | `solution`, `env`, `item_id` (+ `stage`, `model` for drill-down) | `emitItemCost` from app code — the AI-spend source |
| `gen_ai.usage.cost_total` (span attr) | GenAI turn spans | agent observability (already shipping) |

`product` values: `workers-requests`, `workers-cpu`, `do-requests`,
`do-duration`, `do-storage`, `r2-storage`, `r2-class-a`, `r2-class-b`,
`queues-ops`, `containers-vcpu` (priced lower-bound via cpuTimeSec),
`containers-memory-allocated` / `containers-disk-allocated` (usage-only),
`workflows-runs` (usage-only — Workflows bill as Workers CPU).

## Price constants policy

There is **no Cloudflare API for unit prices** — they exist only on pricing
docs pages (verified 2026-08-02). `packages/cost/src/prices.ts` hardcodes
~14 rates, each with its source URL and `asOf` date. The CI job
`price-drift` (`scripts/check-price-drift.mjs`) fetches those pages every
run and **fails when a published number no longer appears** — maintenance is
"CI tells you when Cloudflare changes a price". Update the constant + `asOf`,
re-run, done.

## Secrets

| Name | Where | Scope |
| --- | --- | --- |
| `CF_ANALYTICS_TOKEN` | GitHub secret → scheduler worker | Cloudflare token needing **Account Analytics:Read + Queues:Read + Containers:Read** — the queues/containers collectors resolve ids→names via REST list endpoints, so Analytics:Read alone silently fails those two datasets daily (reusing the deploy token works but widens blast radius) |
| `CF_ACCOUNT_ID` | wrangler var (not secret) | account id for the GraphQL query |

All optional — the cron logs `skipped: [...]` and does nothing until they're
set. Deliberately **not** provisioned to previews (previews never run crons;
admin keys don't belong on ephemeral workers).

## Verifying / running by hand

```bash
CF_ACCOUNT_ID=… CF_ANALYTICS_TOKEN=… \
  pnpm --filter @ice-nine/cost run-once            # prints yesterday's rows
pnpm --filter @ice-nine/cost check-prices          # price-drift check
```

## Dashboard

**Pulumi-managed.** `infra/lib/workers/cost-dashboard.json` (and the GenAI
dashboard next to it) are created/updated/deleted by `pulumi up` on the
`CoralogixDashboard` DYNAMIC resource. Scoping: the GenAI dashboard is
per-env (queries filter the env's application name; environment stack).
The COST dashboard is **per-project**: `Cloud costs — <project>`, every
query filtered to the project's own `solution` label (`ice-nine` here),
owned by the project's OWN **shared stack** (`infra/src/shared`) — "shared"
means shared across a project's envs/deployables, NOT across projects — which
CI reconciles on every deploy (deploy.yml `Pulumi up shared stack` step), so
JSON edits flow automatically. Parity ports create their own copy (meetsum →
`Cloud costs — meetsum`, filtered to `solution="meetsum"`). Cross-project
comparison is done ad hoc in the metrics explorer — query
`cost_provider_usd` / `cost_ai_usd` grouped by `solution` — not via this
dashboard. Previews create no dashboards at all (same policy as alerts)
(`infra/lib/workers/coralogix-dashboard.ts` — the bridged
`coralogix.Dashboard` resource is unusable with `content_json`: its schema
declares `ConflictsWith(name, …)` while Pulumi auto-names `name`; the
dynamic resource calls the dashboards HTTP API directly, verbs
live-verified 2026-08-02). Workflow: edit the JSON → `pulumi preview` shows
`~ dashboard-… update [diff: ~contentJson]` → `pulumi up`. Gated on
`CORALOGIX_API_KEY` (already in CI's pulumi-up env). `cx dashboards` is now
a debugging/export tool only — to refine widgets, build in the Coralogix
UI, export, commit the JSON, `pulumi up`. Metric names arrive with
dots→underscores (`cost_provider_usd`). Widgets: spend (infra vs AI),
spend by environment, Cloudflare spend by product (by env), per-item AI
unit cost.

## Adding cost metrics to a fork/solution

1. Port `packages/cost` (rename scope: `@<solution>/cost`), set
   `SCOPE.prefixes` (+ `prodNames` when prod resources carry no env suffix) in the
   `cost-collect` cron.
2. Set the `CF_ANALYTICS_TOKEN` GitHub secret; add `CF_ACCOUNT_ID` var to the scheduler's
   wrangler env blocks.
3. Call `emitItemCost({solution, env, itemId, usd, stage?, model?})`
   wherever app code computes a per-item AI cost.
4. Port the dashboard JSON into your own shared stack: rename it
   `Cloud costs — <solution>` and swap the `solution="ice-nine"`
   selectors for your own `solution` value.
