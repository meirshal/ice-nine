# Observability: OTel → Coralogix

This template ships a hand-rolled OpenTelemetry core (`@ice-nine/otel`, `packages/otel`) that
sends traces, logs, and metrics from every Worker directly to Coralogix over OTLP/HTTP JSON —
no collector, no sidecar. Existing observability (structured console JSON, Cloudflare Workers
Logs, Logpush → R2) is unchanged; OTLP emission is additive and fully gated: with no Coralogix
credentials configured, every Worker runs telemetry-free with zero behavior change.

## 1. Architecture

### 1.1 Signal flow (per Worker)

```
┌─────────────────────────────────────────────────────────────────────┐
│ Worker (web-app-1 / api-app-1 / worker-app-1 / scheduler / agent-1) │
│                                                                       │
│  handler wrapper (instrumentFetch / instrumentQueue /               │
│                    instrumentScheduled)                              │
│        │                                                             │
│        ├─ beginInvocation(env, ctx)                                 │
│        │     resolveOtelConfig(env) → enabled? (needs               │
│        │       CORALOGIX_SEND_DATA_KEY + OTEL_SERVICE_NAME)         │
│        │     → Invocation { config, buffer: TelemetryBuffer,        │
│        │                    sampled }                                 │
│        │     → AsyncLocalStorage-scoped for the life of the request │
│        │                                                             │
│        ├─ withSpan(...) / startSpan(...)                            │
│        │     app code + @ice-nine/otel wrappers push SpanData     │
│        │     onto the invocation's TelemetryBuffer                   │
│        │                                                             │
│        ├─ logger.info/warn/error(...)  (@ice-nine/common)         │
│        │     registerLogSink() bridge → emitLog() → buffer.addLog() │
│        │     (correlated with the active span's traceId/spanId)      │
│        │                                                             │
│        ├─ emitGauge(name, value, attrs)  (scheduler metrics-tick)    │
│        │     → buffer.addMetric()                                    │
│        │                                                             │
│        └─ finishInvocation(): ctx.waitUntil(buffer.flush())         │
│              flush() POSTs one batched request per non-empty signal: │
│                POST {endpoint}/v1/traces   (encodeSpans)             │
│                POST {endpoint}/v1/logs     (encodeLogs)              │
│                POST {endpoint}/v1/metrics  (encodeMetrics)           │
│              Authorization: Bearer <CORALOGIX_SEND_DATA_KEY>         │
│              endpoint = https://ingress.<CORALOGIX_DOMAIN>            │
│                          (default eu2.coralogix.com)                 │
└─────────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    Coralogix EU2 (ingress.eu2.coralogix.com)
                    resource attrs: service.name = OTEL_SERVICE_NAME
                                    cx.application.name = ice-nine-<INFR_ENV>
                                    cx.subsystem.name = OTEL_SERVICE_NAME
```

Export failures (`!res.ok` or a thrown `fetch` error) are logged as a `console.warn` and the
batch is dropped — telemetry never fails the request it's attached to
(`packages/otel/src/export.ts`, `TelemetryBuffer.flush()`).

### 1.2 Trace propagation — web → api → queue → worker

```
Browser
  │  GET/POST (no traceparent yet)
  ▼
web-app-1  instrumentFetch()  starts root SERVER span
  │  (workers/app.ts, apps/web-app-1/app/lib/api.server.ts)
  │
  ├─ apiFetch(): forwards CF Access JWT + currentTraceparent() header
  │      ──────────────────────────────────────────────────► api-app-1
  │                                          Hono middleware extracts
  │                                          `traceparent`, starts a
  │                                          child SERVER span
  │                                              │
  │                                              ▼
  │                                     POST /workflow/dispatch
  │                                     env.MAIN_QUEUE.send({
  │                                       type, payload,
  │                                       meta: queueMeta()   // {traceparent, enqueuedAt}
  │                                     })
  │                                              │
  │                                              ▼
  │                                     worker-app-1 queue() handler
  │                                     withQueueMessageSpan(msg, ...)
  │                                       parseTraceparent(body.meta.traceparent)
  │                                       → CONSUMER span, child of the
  │                                         producing trace
  │                                     (retries carry the same `meta`,
  │                                      so retry spans stay in-trace)
  │
  └─ /agent/* + /workflows/* proxy: forwards currentTraceparent()
         ──────────────────────────────────────────────────► agent-1
                                            Hono middleware in src/app.ts
                                            extracts `traceparent`, starts
                                            a child SERVER span
                                                │
                                                ▼
                                     Flue observe() subscriber
                                     (src/observability.ts) re-parents
                                     GenAI spans onto the active span:
                                       "invoke_agent chat"   (INTERNAL, one per agent run)
                                       "chat <model>"        (CLIENT)
                                       "execute_tool <name>"  (INTERNAL)
```

One trace id spans the whole web → api → queue hop, and separately the whole
web → agent → LLM/tool-call hop. There is no single trace across BOTH branches unless a
caller manually links them.

The DO/WebSocket chat path (Flue's hibernated-WebSocket handling) never enters `app.ts`'s Hono
middleware, so it has no ALS `Invocation`. In that case the `observe()` subscriber falls back
to a **standalone immediate send**: a fresh `TelemetryBuffer` is created, the GenAI spans are
added and flushed right away (own root trace, not joined to any HTTP trace). Same fallback
applies to the `periodic-summary` workflow's run-level span (workflow DOs also have no ALS
invocation — `run()` in `apps/agent-1/src/workflows/periodic-summary.ts` builds its own
`TelemetryBuffer` explicitly on both the success and error exit paths).

## 2. Configuration reference

All names below are read verbatim by `resolveOtelConfig()` (`packages/otel/src/config.ts`).

| Name | Kind | Where | Default | Effect |
|---|---|---|---|---|
| `CORALOGIX_SEND_DATA_KEY` | secret | all 5 apps | *(unset)* | Ingestion key. **Empty or unset ⇒ `enabled: false` ⇒ every OTel call in this package is a no-op** (`beginInvocation` returns `undefined`, wrappers fall through to the raw handler, `emitLog`/`emitGauge` return immediately). |
| `OTEL_SERVICE_NAME` | var | all 5 apps | *(unset → empty string, also disables)* | Becomes both `service.name` and `cx.subsystem.name`. Per-app value: `web-app-1`, `api-app-1`, `worker-app-1`, `scheduler`, `agent-1` (see each `wrangler.jsonc`). |
| `CORALOGIX_DOMAIN` | var | all 5 apps | `eu2.coralogix.com` (code default; also the literal value set in every `wrangler.jsonc`) | Ingress host: endpoint = `https://ingress.<domain>`. |
| `INFR_ENV` | var | all 5 apps | `unknown` | Becomes `cx.application.name = ice-nine-<INFR_ENV>` (e.g. `ice-nine-dev`, `ice-nine-preview-<slug>`). |
| `OTEL_TRACES_SAMPLE_RATE` | var | all 5 apps | `1` (falls back to `1` if unset, non-numeric, or outside `[0,1]`) | Probability (`Math.random() < sampleRate`) that a given invocation is sampled at all (`Invocation.sampled`). **Note:** a remote parent's `sampled` flag in an incoming `traceparent` is not honored — only the local rate governs whether spans are recorded for that invocation. |
| `OTEL_GENAI_CAPTURE_CONTENT` | var | agent-1 only | `"false"` (string) | When exactly `"true"`, the GenAI mapper (`apps/agent-1/src/observability.ts`) attaches `gen_ai.input.messages` / `gen_ai.output.messages` (JSON strings) to `chat <model>` spans. Off by default — privacy-safe default; message content is not sent to Coralogix unless explicitly opted in. |

**Both gates matter together**: `enabled = apiKey.length > 0 && subsystem.length > 0` — a
Worker with `CORALOGIX_SEND_DATA_KEY` set but no `OTEL_SERVICE_NAME` (or vice versa) still
no-ops.

**Data-splitting contract**: Coralogix has exactly two first-class partitioning fields, and
we encode them consistently — `application` = `<project>-<env>` (`cx.application.name`, e.g.
`ice-nine-dev`; this is what drives quota/TCO policies, scopes, and alert filters) and
`subsystem` = `<service>` (`cx.subsystem.name` = `OTEL_SERVICE_NAME`, e.g. `api-app-1`).
Analytics-grade metrics additionally carry explicit `solution` + `env` labels so they can be
sliced without parsing the application name — the cost metrics (`cost_provider_usd`,
`cost_ai_usd`) are the canonical example, and the per-project cost dashboard filters on
`solution` accordingly.

**Local dev** (`pnpm dev` / per-app `wrangler dev`): no `.dev.vars` entry for
`CORALOGIX_SEND_DATA_KEY` is provisioned by default anywhere in this repo, so local dev is
telemetry-off by default. To opt in locally, add `CORALOGIX_SEND_DATA_KEY=...` to the
relevant app's `.dev.vars` (gitignored) — `OTEL_SERVICE_NAME` and `CORALOGIX_DOMAIN` are
already set as `vars` in the `dev` env block of each `wrangler.jsonc`.

**Preview environments**: the preview Pulumi stack mints its **own** per-PR
`CORALOGIX_SEND_DATA_KEY` via the same gated `createCoralogixResources()` factory
(`infra/src/preview/index.ts` calls it directly, same as the environment stack) — it is
NOT inherited from the environment stack's output. This requires `CORALOGIX_API_KEY` to be
present in the preview CI environment; see §3.

## 3. Bootstrap runbook

**Current account state** (already done, no action needed):
- A Coralogix EU2 account exists.
- The management API key was minted and stored as the GitHub Actions secret
  `CORALOGIX_API_KEY` on 2026-07-16.
- `CORALOGIX_ENV=EU2` is passed alongside it wherever the key is used (`.github/workflows/deploy.yml`,
  the `pulumi-up` job for the environment stack).
- The team id is stored as the GitHub Actions secret `CORALOGIX_TEAM_ID`
  and as `coralogixTeamId` stack config on dev/staging/prod (set 2026-07-20). The
  Coralogix API **requires** an explicit key owner (`owner.teamId`) — live-verified;
  `owner: {}` is rejected. Forks: the management key MUST be a **Team key** (a personal/user key gets 403 on
  team-owned key creation — live-verified); read your team id from the key's own
  metadata: `cx iam api-keys get <keyId> -o json` → `owner.teamId`.

### What `pulumi up` provisions

`infra/lib/workers/coralogix.ts`'s `createCoralogixResources()` is gated on
`coralogixEnabled()` (`Boolean(process.env.CORALOGIX_API_KEY)`):

- **If `CORALOGIX_API_KEY` is unset**: creates zero Coralogix resources, returns an empty-string
  `sendDataKey` output. `pulumi preview`/`up` stay clean for forks that haven't opted in.
- **If set**: creates a `coralogix.Provider` (`apiKey` + `env` from `CORALOGIX_API_KEY` /
  `CORALOGIX_ENV`), then a `coralogix.ApiKey` with `presets: ['SendData']` scoped to that
  provider, named `ice-nine-<envName>-send-data`. The key value is exported as the secret
  Pulumi output `coralogixSendDataKey` (both `infra/src/environment/index.ts` and
  `infra/src/preview/index.ts` export it under that name).
- **Environment stack only** (`infra/src/environment/index.ts` passes
  `createAlertsAndDashboard: true`; the preview stack does not pass it, so it defaults to
  falsy): also creates the three baseline alerts (§5) and, additionally gated on
  `CORALOGIX_DASHBOARD=true`, the GenAI dashboard. Preview stacks get only the Send-Your-Data
  key — no alerts, no dashboard, to avoid per-PR alert noise that outlives the PR faster than
  `pulumi destroy` runs.

### How the key reaches each Worker

1. `pulumi stack output --json --show-secrets` is captured into a `.pulumi-outputs/<env>.json`
   artifact by the `pulumi-up` job in `.github/workflows/deploy.yml`.
2. Each per-app deploy job downloads that artifact, extracts `coralogixSendDataKey` with
   `jq -r '.coralogixSendDataKey // empty'`, masks it (`::add-mask::`), and exports it as
   `CORALOGIX_SEND_DATA_KEY` via `$GITHUB_ENV`.
3. The `wrangler-deploy-app` composite action's `secrets:` list includes
   `CORALOGIX_SEND_DATA_KEY`, so it's piped into `wrangler secret put` for that Worker.
4. `APP_SECRETS` in `packages/dev-tools/src/lib/wrangler.ts` lists `CORALOGIX_SEND_DATA_KEY`
   for all five apps (`api-app-1`, `web-app-1`, `worker-app-1`, `scheduler`, `agent-1`); empty
   values are skipped, so an unconfigured account still deploys cleanly.
5. **Preview `create`** (`packages/dev-tools/src/commands/preview.ts`): after `pulumi up`, reads
   `outputs.coralogixSendDataKey` and — if present — sets
   `process.env.CORALOGIX_SEND_DATA_KEY` in-process before calling `deployAllApps(slug)`, so
   `putWorkerSecrets` picks it up the same way the other agent-1 secrets do.
6. **Known gap — preview `refresh`**: the `refresh` subcommand re-hydrates the wrangler env
   blocks (`generateWranglerEnv`) and calls `deployAllApps(slug)`, but it does **not** re-read
   `coralogixSendDataKey` from the stack outputs or set the env var first. A `refresh` alone
   will not (re)provision `CORALOGIX_SEND_DATA_KEY` on a preview Worker that doesn't already
   have it set — only `preview create` does. If a preview needs telemetry restored after a
   `refresh`-only redeploy, use `preview create` again (idempotent against existing Pulumi
   state) or set the secret manually.

### Key rotation

The Send-Your-Data key (`CORALOGIX_SEND_DATA_KEY`) is Pulumi-managed, not hand-rotated:
1. Taint or replace the `coralogix.ApiKey` resource (`pulumi up` after bumping something that
   forces replacement, or `pulumi state` surgery) to mint a new key value.
2. Re-run the deploy workflow (or `sdlc preview create`) so the new value flows through the
   pipeline in §3 to every Worker.
3. The management key (`CORALOGIX_API_KEY`, the GitHub Actions secret) is a manually-minted
   credential in the Coralogix UI — rotate it there, then update the GitHub secret directly
   (never via the agent, per this repo's credential-handling rules); no code change needed.

### 3.1 Querying: always use Frequent Search (no archive on this account)

This account intentionally has **no archive bucket** (no AWS/GCP). Consequences, live-verified 2026-07-20:

- In the UI Explore screen and the dataset tree, telemetry lives under **`frequentsearch/logs`
  and `frequentsearch/spans`**. The `default/logs` / `default/spans` datasets are backed by the
  (nonexistent) archive and will always be empty — that is expected, not a bug.
- `cx` CLI: **always pass `--tier frequent`** (its default tier is `archive` when no profile
  default is set — querying it silently returns nothing).
- Metrics naming (verified against live data): OTLP metric names reach PromQL with dots →
  underscores and resource attrs as `cx_*` labels, e.g.
  `queue_backlog_messages{queue_name="dlq", cx_application_name="ice-nine-dev"}` and
  `cron_heartbeat{cron_spec="*/5 * * * *"}` — exactly what the provisioned alerts query.
- Dev environment mechanics: dev's wrangler env block is synthesized at deploy time from each
  app's `__preview_template` (`generate-wrangler-env --slug dev`). Template edits therefore
  affect dev AND previews; the preview-only cron bypass derives from `INFR_ENV` in the
  scheduler handler, not from the template.

## 4. Live verification per acceptance criterion

All of the following assume a deployed staging (or dev) environment with
`CORALOGIX_API_KEY` set at `pulumi up` time and Workers deployed with `CORALOGIX_SEND_DATA_KEY`
provisioned (§3).

### (a) A staging request produces logs + a trace in Coralogix, tagged with env/app

1. Hit any route on the staging front door (e.g. `GET /` or `GET /api-ping` on web-app-1).
2. In Coralogix: **Explore → Logs**, filter
   `coralogix.metadata.applicationName:"ice-nine-staging"` — you should see the structured
   JSON log lines emitted by `@ice-nine/common`'s logger (bridged via `registerLogSink` in
   `packages/otel/src/wrappers.ts`), each carrying `cx.application.name` /
   `cx.subsystem.name` resource attributes plus, when logged inside a span, correlated
   `trace_id`/`span_id`.
3. **Explore → Tracing**, filter the same application name and `cx.subsystem.name:"web-app-1"`
   — the root span is named `"<HTTP method> <path>"` (e.g. `GET /`), kind `SERVER`, with
   `http.request.method` and `url.path` attributes and `http.response.status_code` set on
   completion.

### (b) A single trace spanning web → api → queue job

`/workflow/dispatch` is **not** proxied through web-app-1's front door — `workers/app.ts` /
`workers/routing.ts` only intercept `/agent*` and `/workflows*` (the agent/workflow-run
surfaces on agent-1). `POST /workflow/dispatch` lives entirely in api-app-1
(`apps/api-app-1/src/routes/workflow.ts`), which has **no public hostname** in any deployed
environment (BFF-only topology) — it's reached only via web-app-1's `API` service binding from
a loader/action, or directly in local dev.

Two ways to actually exercise this criterion:

- **Local dev** (`pnpm dev`, all 5 Workers running): call api-app-1 directly on
  `http://localhost:8000`. The route requires a valid CF Access JWT
  (`workflowRoutes.use('/workflow/*', authMiddleware())`) — locally this typically means
  going through web-app-1's authenticated session and adding a loader/action that calls
  `apiFetch(request, env, '/workflow/dispatch', { method: 'POST', body: ... })`
  (`apps/web-app-1/app/lib/api.server.ts`), since api-app-1 itself has no login flow of its own.
- **In a deployed env**: add (or reuse, if one exists) a web-app-1 loader/action that calls
  `apiFetch()` against `/workflow/dispatch` — that's the only network path that both (1) is
  reachable from outside CF Access-authenticated browsers and (2) forwards the CF Access JWT
  api-app-1 requires. There is currently no such route wired in `apps/web-app-1/app/` by
  default; this is a BFF endpoint meant to be called from application code, not curled
  directly against a public URL.

Request body: `{ "type": "sample-job", "payload": { "message": "hello", "correlationId": "..." } }`
(or omit `type`/`payload` entirely — the route defaults `type` to `"sample-job"` and `payload`
to the raw body). The handler calls `env.MAIN_QUEUE.send({ type, payload, meta: queueMeta() })`,
stamping `meta.traceparent` from the current span.

Once dispatched, **Explore → Tracing**, search by the root span's trace id (found via the
`traceparent` in api-app-1's response headers if instrumented, or by searching
`cx.subsystem.name:"worker-app-1"` around the dispatch time) — you should see:
`POST /workflow/dispatch` (api-app-1, SERVER) → `queue sample-job` (worker-app-1, CONSUMER,
child span via `withQueueMessageSpan`) in one trace, with `ice_nine.job.outcome=ok` on
success.

### (c) Chat turn + cron workflow spans with token counts

- **Chat turn**: open `/chat` on the front door and send a message. In Coralogix
  **Explore → Tracing**, query `gen_ai.provider.name:anthropic` (verified attribute name —
  set unconditionally on every `chat <model>` span in
  `apps/agent-1/src/observability.ts`'s `genAiSpansFromEvent`, defaulting to `'anthropic'` when
  Flue's event doesn't supply a provider). Each `chat <model>` span (kind `CLIENT`) carries
  `gen_ai.operation.name=chat`, `gen_ai.request.model`, `gen_ai.usage.input_tokens`,
  `gen_ai.usage.output_tokens`, `gen_ai.usage.cache_read_tokens`, `gen_ai.usage.cache_write_tokens`,
  `gen_ai.usage.cost_total`, and `gen_ai.response.finish_reasons`. Tool calls show up as sibling
  `execute_tool <name>` spans with `gen_ai.tool.name` / `gen_ai.tool.call.id`. The whole agent run
  is also wrapped in one `invoke_agent chat` span (kind `INTERNAL`), emitted from Flue's paired
  `agent_start` / `agent_end` events (`gen_ai.operation.name=invoke_agent`,
  `gen_ai.agent.name=chat`, `gen_ai.conversation.id` when available) — if `agent_end` arrives
  without a prior `agent_start` for that `instanceId` (e.g. the subscriber registered mid-run),
  the span is emitted with zero duration rather than dropped.
- **Cron-triggered workflow**: trigger the `periodic-summary` workflow, either by waiting for
  its `0 9 * * *` cron tick (`apps/scheduler/src/cron-jobs/agent-workflow-tick.ts`) or by
  calling `POST /agent/workflows/periodic-summary` directly (via web-app-1's `/workflows` proxy,
  or against agent-1 directly in local dev) with
  `{ "trigger": "cron", "payload": {} }`. Look for a `workflow periodic-summary` span (kind
  `SERVER`, attributes `flue.run_id`, `ice_nine.workflow.trigger`,
  `gen_ai.agent.name=periodic-summary`) plus its own `chat <model>` / `execute_tool <name>`
  child-shaped spans (these are separate root traces from the workflow span itself, since the
  workflow DO has no ALS invocation to parent them onto — see §1.2). Token counts and duration
  are also logged structurally via `ctx.log.info('periodic_summary.complete', { inputTokens,
  outputTokens, totalCost, runDurationMs, ... })` — visible in **Explore → Logs**.

### (d) Poison job → DLQ → alert

The sample job (`apps/worker-app-1/src/jobs/sample-job.ts`, registered under job `type:
"sample-job"`) accepts an optional `poison: boolean` field in its Zod schema
(`sampleJobSchema`); when `true`, the handler immediately `throw`s
`new Error('poisoned test job (intentional, exercises retry → DLQ → alert)')`.

Dispatch via the same `/workflow/dispatch` path as in (b) (local dev `:8000`, or a web-app-1
BFF action) — repeated four times, or once and let the retry backoff play out:

```
curl -X POST http://localhost:8000/workflow/dispatch \
  -H 'Content-Type: application/json' \
  -H 'Cf-Access-Jwt-Assertion: <forwarded CF Access JWT>' \
  -d '{"type":"sample-job","payload":{"poison":true}}'
```

(In a deployed env, this must go through a web-app-1 loader/action's `apiFetch()` call rather
than a bare `curl`, per the BFF-only topology explained in (b).)

Each delivery: `def.handler(...)` throws → `worker-app-1/src/index.ts`'s `queue()` loop catches
it, calls `span?.recordException(error)`, sets
`ice_nine.job.outcome` to `'retry'` (attempts + 1 < 3) or `'dlq-bound'` (attempts + 1 >= 3,
matching `max_retries: 3` in `wrangler.jsonc`), and calls
`msg.retry({ delaySeconds: backoffSeconds(msg.attempts) })` (`min(900, 30 * 2^attempts)`
seconds). After the 3rd failed attempt (4 total deliveries: attempts 0,1,2 retried, the
message then routes to the configured DLQ per Cloudflare Queues' own retry-exhaustion behavior).

Where to watch:
- **Explore → Tracing**: each delivery is its own `queue sample-job` CONSUMER span (parented on
  the original dispatch trace via `meta.traceparent`), status `ERROR`, with
  `ice_nine.job.outcome` flipping to `dlq-bound` on the last attempt.
- **Metrics / Alerts**: `apps/scheduler/src/cron-jobs/metrics-tick.ts` runs every 5 minutes,
  reads `env.MAIN_QUEUE.metrics()` / `env.MAIN_QUEUE_DLQ.metrics()`, and emits
  `queue.backlog.messages{queue.name="dlq"}` (plus `queue.backlog.bytes`,
  `queue.oldest_message_age_ms`) as OTLP gauges once the poisoned message lands in the DLQ.
  The `dlq-nonempty-<env>` alert (§5) fires once Coralogix's PromQL surface shows that gauge
  above 0 — verify the exact metric/label naming live (see the note in §5) before relying on
  the alert firing exactly as configured.

## 5. Alert + dashboard catalog

All three defined in `infra/lib/workers/coralogix.ts`'s `createAlerts()`, environment stacks
only (`createAlertsAndDashboard: true` only in `infra/src/environment/index.ts`; the preview
stack does not create alerts).

| Alert | Priority | Type | Condition | Tuning knob |
|---|---|---|---|---|
| `[<env>] error rate high` | P2 | `logsThreshold` | Lucene filter `coralogix.metadata.applicationName:"ice-nine-<env>" AND coralogix.metadata.severity:(Error OR Critical)`, threshold `10` over `10_MINUTES`, `MORE_THAN`, grouped by `coralogix.metadata.subsystemName` | Threshold count / time window in the `rules[].condition` block |
| `[<env>] DLQ non-empty` | P1 | `metricThreshold` (PromQL) | `max(queue_backlog_messages{queue_name="dlq", cx_application_name="ice-nine-<env>"}) > 0`, `MORE_THAN` threshold `0` over `10_MINUTES` | The PromQL string itself |
| `[<env>] cron heartbeat missing` | P2 | `metricThreshold` (PromQL) | `sum(cron_heartbeat{cx_application_name="ice-nine-<env>"})`, `LESS_THAN` threshold `1`, `forOverPct: 100` over `30_MINUTES` | Window vs. actual cron cadence (`*/5 * * * *` for metrics-tick, others per `apps/scheduler/wrangler.jsonc`) |

**Important — unverified PromQL naming.** The DLQ and missed-cron alerts assume Coralogix's
PromQL surface exposes the OTLP metric names `queue.backlog.messages` / `cron.heartbeat`
(emitted by `emitGauge()`) as `queue_backlog_messages` / `cron_heartbeat` (dot→underscore),
with `cx_application_name` / `queue_name` as the corresponding label names. This has **not**
been confirmed against live Coralogix ingested data as part of this change. Once traffic is
flowing, open Coralogix's Explore/PromQL UI, confirm the actual metric and label names, and
adjust the `promql` strings in `infra/lib/workers/coralogix.ts` if they differ. The Lucene
query on the error-rate alert uses Coralogix's documented `coralogix.metadata.*` log fields and
is more likely to be correct as written.

No `notificationGroup` (Slack/PagerDuty routing) is wired — alerts fire into the Coralogix UI's
default alert list only. Add a `notificationGroup` + `coralogix.Connector` resource to route
them externally.

### GenAI dashboard

Gated on **both** `CORALOGIX_API_KEY` (account-level gate) **and** `CORALOGIX_DASHBOARD=true`
(dashboard-specific gate, both checked in `createGenAiDashboard()`). Currently OFF by default
everywhere. `infra/lib/workers/genai-dashboard.json` is a **placeholder** — the generated
Coralogix Terraform provider SDK exposes `contentJson` as an opaque, server-validated JSON blob
with no typed widget schema, so a confidently-correct dashboard could not be hand-authored here.
Follow-up: build the intended widgets (token usage over time, cost over time, LLM p95 latency,
tool-error rate) in the Coralogix dashboard editor UI once live data exists, export the JSON via
Dashboard → ⋯ → Export, and replace the placeholder file with the real structure.

### 5.1 GenAI dashboard is API-managed (not Pulumi) — why

The bridged Terraform provider cannot create content-JSON dashboards (its schema declares
`content_json` `ConflictsWith` `name`/`description`/`layout`/`variables` — provider source
verified 2026-08-02 — while Pulumi auto-names `name` even when omitted; live-verified three
ways on 2026-07-20). **Dashboards are therefore Pulumi-managed via the `CoralogixDashboard`
DYNAMIC resource** (`infra/lib/workers/coralogix-dashboard.ts`), which calls the dashboards
HTTP API directly (create/replace/delete verbs live-verified 2026-08-02). The committed
JSONs (`genai-dashboard.json`, `cost-dashboard.json`) are the source of truth: edit →
`pulumi preview` shows the content diff → `pulumi up`. Gated on `CORALOGIX_API_KEY`
(already in CI's pulumi-up env — dashboards deploy with everything else). `cx dashboards`
remains useful for exporting UI-built widgets back into the committed JSON.

## 6. Deferred / upgrade paths

- **AI Center** (Application Catalog, AI Explorer, Evaluations, Guardrails, AI-SPM) reads trace
  data exclusively from a customer-owned S3/GCS archive bucket. This template's no-AWS/no-GCP
  policy means no archive bucket exists, so AI Center is deferred, not designed out — the spans
  already emitted (`invoke_agent chat`, `chat <model>`, `execute_tool <name>`, full `gen_ai.*`
  semconv) are exactly the schema AI Center consumes. Adding an archive bucket later (or asking Coralogix about a
  managed-storage option) unlocks it with **zero code change**.
- **Cloudflare native trace export** (open beta at design time) was rejected for this iteration:
  destinations require manual per-account dashboard setup (no API/IaC — hostile to a forkable
  template), no queue producer→consumer trace linking, no metrics support, and no control over
  Coralogix `cx.*` resource attributes. Swap-in criteria before reconsidering: (1) W3C
  `traceparent` propagation support across service bindings + queues, and (2) destination
  configuration becomes IaC-expressible (Terraform/Pulumi resource, not click-ops).
- **Flue 1.0 `@flue/opentelemetry` adapter**: the hand-rolled `observe()` → GenAI-span mapper in
  `apps/agent-1/src/observability.ts` exists because Flue 0.9.2's official adapter
  (`@flue/opentelemetry@0.9.2`) requires full `TracerProvider` wiring and its pre-1.0 attribute
  mapping predates full GenAI-semconv coverage. Documented upgrade path: once Flue reaches 1.0
  (1.0-beta.3+ emits full GenAI semconv natively per its changelog), swap the subscriber in
  `src/observability.ts` for the official adapter and retire `genAiSpansFromEvent`.
- **`OTEL_GENAI_CAPTURE_CONTENT`**: off (`"false"`) by default in every env block of
  `apps/agent-1/wrangler.jsonc`. Flip to `"true"` per-env only when prompt/response content
  capture in Coralogix is an accepted privacy tradeoff for that environment — it adds
  `gen_ai.input.messages` / `gen_ai.output.messages` (full message JSON as strings) to every
  `chat <model>` span.
