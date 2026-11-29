# System Architecture

Full architecture of `ice-nine` — the runtime topology, authentication, data plane, async processing, the agent platform, the feedback/evals loop, observability (including how logs reach Coralogix), infrastructure-as-code, environments, and CI/CD.

> **Snapshot note.** Describes `main` at `0d04cff` (2026-08-02). Companion deep-dives: [docs/observability.md](./observability.md), [docs/workflows.md](./workflows.md), [README.md](../README.md) (bootstrap + IaC model), [AGENTS.md](../AGENTS.md) (working guide), `apps/agent-1/README.md` (agent walkthroughs). Where this doc and the code disagree, the code wins — see [Known gaps](#15-known-gaps--stale-doc-notes) for discrepancies that existed at snapshot time.

---

## 1. Bird's-eye view

The system is a **BFF (backend-for-frontend) topology on Cloudflare Workers**: exactly one Worker (`web-app-1`) has a public hostname, fronted by one Cloudflare Access application federated to Descope via OIDC. Every other Worker is private — reachable only over service bindings — and re-verifies the forwarded CF Access JWT rather than trusting the edge. Data-plane resources (Neon Postgres via Hyperdrive, R2, KV, Queues) are Pulumi-owned; Worker code, secrets, and the front-door custom domain are wrangler-owned. Each environment (dev / staging / production / per-PR preview) is a complete, isolated copy of the whole stack.

```mermaid
flowchart TB
    browser["Browser"]

    subgraph edge["Cloudflare edge"]
        waf["WAF rate limit<br/>100 req / 10 s per IP+colo"]
        access["CF Access app<br/>front-door hostname"]
    end

    descope["Descope (OIDC IdP)"]

    subgraph fleet["Workers (one set per environment)"]
        web["web-app-1<br/>PUBLIC front door<br/>RR v7 SSR + BFF + proxy"]
        api["api-app-1<br/>Hono REST — internal"]
        agent["agent-1<br/>Flue chat agent + workflows<br/>Durable Objects"]
        worker["worker-app-1<br/>queue consumer"]
        sched["scheduler<br/>cron producer"]
        wf["SamplePipeline<br/>Cloudflare Workflow"]
    end

    subgraph data["Data plane (Pulumi-owned, per environment)"]
        hd["Hyperdrive"]
        neon["Neon Postgres"]
        r2u["R2 uploads"]
        r2a["R2 agent-1"]
        kv["KV cache / agent-1 KV"]
        q["Queue main + DLQ"]
    end

    subgraph obs["Observability sinks"]
        cx["Coralogix EU2<br/>traces / logs / metrics"]
        r2logs["R2 shared-logs<br/>Logpush archive"]
    end

    anthropic["Anthropic API"]
    brave["Brave Search (opt-in)"]

    browser --> waf --> access
    access <--> descope
    access --> web
    web -->|"API service binding"| api
    web -->|"AGENT_1 binding<br/>/agent + /workflows proxy, WS"| agent
    api --> hd --> neon
    api --> r2u
    api --> q
    sched --> q
    q --> worker
    worker -->|"AGENT_1 binding"| agent
    worker --> wf
    worker --> hd
    agent --> anthropic
    agent -.-> brave
    agent --> r2a
    fleet -->|"OTLP/HTTP JSON"| cx
    fleet -->|"Logpush workers_trace_events"| r2logs
```

### The Worker fleet

| Worker | Trigger | Public? | Role |
| --- | --- | --- | --- |
| `web-app-1` | `fetch` | **Yes — the only one** | React Router v7 framework-mode SSR; BFF proxy to api-app-1 and agent-1; auth enforcement in loaders |
| `api-app-1` | `fetch` | No | Hono v4 REST API; DB owner (Hyperdrive→Neon), R2 uploads, queue producer |
| `agent-1` | `fetch` (DOs) | No | Flue 0.9.x chat agent (WebSocket) + durable agent workflows + codemode sandbox |
| `worker-app-1` | `queue` | No | Sole queue consumer (`defineJob`: Zod + retry + DLQ); hosts the `SamplePipeline` Cloudflare Workflow |
| `scheduler` | `scheduled` | No | Cron producer — every cron tick becomes a queue envelope (plus a metrics tick) |

`apps/evals-console` is the sixth app but **not a Worker** — a local-only Node console (see [§8](#8-feedback-loop-and-evals)).

---

## 2. Runtime topology and reachability

### Service-binding adjacency

| From | Binding | To | Purpose |
| --- | --- | --- | --- |
| web-app-1 | `API` | api-app-1 | BFF data calls from RR loaders/actions (`apiFetch`) |
| web-app-1 | `AGENT_1` | agent-1 | Proxy for `/agent/*` (passthrough, WS preserved) and `/workflows/*` (rewritten to `/agent/workflows/*`) |
| worker-app-1 | `AGENT_1` | agent-1 | Cron relay: `agent-workflow-tick` job POSTs workflow triggers |
| worker-app-1 | `SAMPLE_PIPELINE` | SamplePipeline (Workflow) | One-line shim from the `sample-pipeline` queue job |

api-app-1, scheduler, and agent-1 have **no outbound service bindings** (they are queue producers at most). Service bindings are in-process at the edge: no public URL, no CORS, no extra TLS hop.

**Reachability rules:**

- agent-1 and api-app-1 have no routes or custom domains. agent-1 is reachable *only* via web-app-1's proxy (public, Access-fronted) and worker-app-1's cron relay (internal).
- web-app-1 has **no inbound service binding** — the only way in is the public CF-Access-fronted hostname, so the edge Access check plus loader-level `requireAccess()` is its defense.
- Do not give api-app-1 or agent-1 a public hostname without also giving them their own Access application.

### Worker names and hostnames per environment

| Environment | Env key | Front door (web-app-1 route) | Worker naming |
| --- | --- | --- | --- |
| dev | *(top-level)* | `dev.<rootDomain>` | `ice-nine-<app>` |
| staging | `staging` | `staging.<rootDomain>` | `ice-nine-<app>-staging` |
| production | `production` | `app.<rootDomain>` | `ice-nine-<app>-prod` or `-production` (inconsistent — see [§15](#15-known-gaps--stale-doc-notes)) |
| preview (per PR) | `<slug>` (generated) | `<slug>.<rootDomain>` | `ice-nine-<app>-<slug>` |

The front-door custom domain is created **by wrangler at deploy time** from web-app-1's `routes: [{ pattern, custom_domain: true }]` — deliberately not Pulumi-managed, to avoid the two-phase-apply cycle (a Pulumi `WorkersCustomDomain` requires the Worker to exist first). `pulumi up` → `wrangler deploy`, once, in that order.

### Local dev ports

| Worker | HTTP | Inspector |
| --- | --- | --- |
| web-app-1 | 3001 | 9230 |
| api-app-1 | 8000 | 9231 |
| worker-app-1 | 8789 | 9232 |
| scheduler | 8790 | 9233 |
| agent-1 | 8791 | 9234 |
| evals-console | 4400 (API) / 4401 (UI) | — |

---

## 3. Edge and authentication

One CF Access application per environment protects the front-door hostname. There is **no group-based routing** — the Access policy admits any user who authenticates through the client's Descope project (isolation is per Descope project, one per client). The CF Access JWT carries no `custom.groups` claim.

### CF Access ⇄ Descope OIDC federation

The `global` Pulumi stack creates the Descope project (MANAGED mode: official `@descope/pulumi-descope` provider + a dynamic resource that mints an access key used as the OIDC client secret) and registers it as a `ZeroTrustAccessIdentityProvider` (type `oidc`, PKCE enabled, scopes `openid email profile`, Descope JWKS certs URL). Each environment/preview stack then creates its Access application + allow policy via `createSelfHostedApp` (`infra/lib/workers/access.ts`) — session 24 h, `autoRedirectToIdentity: true`, HTTP-only cookie.

```mermaid
sequenceDiagram
    participant B as Browser
    participant CF as CF Access (edge)
    participant D as Descope
    participant W as web-app-1
    participant A as api-app-1

    B->>CF: GET https://dev.rootDomain/chat
    alt no valid CF_Authorization cookie
        CF->>B: 302 to team.cloudflareaccess.com login
        B->>D: 302 api.descope.com/oauth2/v1/authorize (PKCE)
        D->>B: authenticate (session / magic link / OTP)
        B->>CF: 302 callback with code
        CF->>D: exchange code, validate ID token via Descope JWKS
        CF->>B: mint CF Access JWT (iss=team, aud=app-aud),<br/>set CF_Authorization cookie, 302 back
    end
    B->>CF: original request + cookie
    CF->>W: forward, cf-access-jwt-assertion header attached
    W->>W: requireAccess() — jose.jwtVerify vs team JWKS
    W->>A: apiFetch() over API binding, forwards JWT + traceparent
    A->>A: authMiddleware() — verifies the same JWT
    A-->>W: JSON
    W-->>B: SSR HTML
```

### Defense in depth — JWT verified at every hop

| Layer | Where | What it checks |
| --- | --- | --- |
| Edge | CF Access app (Pulumi) | Cookie/JWT validity before the request reaches any Worker |
| web-app-1 | `app/lib/auth.server.ts` — `requireAccess()` / `getIdentity()` | `jose.jwtVerify` against `<team>.cloudflareaccess.com/cdn-cgi/access/certs`, issuer + audience; per-team JWKS cache. Also gates the `/agent` + `/workflows` proxy *before* touching the binding |
| api-app-1 | `src/middleware/auth.ts` | Same jose verification of the forwarded JWT; sets `c.var.user` |
| agent-1 | `verifyAccess` (from `@ice-nine/feedback-runtime`, re-exported at `src/lib/access.ts`) | Gates `/agent/admin*`, every workflow `route`, and chat connect. Chat additionally enforces `instanceIdMatchesPrincipal` — the conversation instance id `<principalKey>__<slug>` must match the caller's `sub` (prevents cross-user DO access) |

Token sources everywhere: `cf-access-jwt-assertion` header or `CF_Authorization` cookie. Config per Worker: `CF_ACCESS_TEAM` (team domain, **with `https://` prefix** — a bare domain double-appends `.cloudflareaccess.com` and 401s everything) and `CF_ACCESS_AUD`.

### Signout and rate limiting

- `/logout` and `/signout` on web-app-1 clear the `CF_Authorization` cookie and 302 to the Access `/cdn-cgi/access/logout` endpoint (`workers/routing.ts` — `buildSignoutResponse`).
- The environment stack attaches a **zone-phase `http_ratelimit` ruleset** to the front-door host (`infra/lib/workers/ratelimit.ts`): block when one `ip.src`+`cf.colo.id` exceeds 100 requests / 10 s, mitigation 60 s. Not applied to previews.

---

## 4. Request flows

### SSR page / BFF data flow

RR v7 loaders run in web-app-1. Protected loaders call `requireAccess()`, then `apiFetch(request, env, path)` (`app/lib/api.server.ts`) — a service-binding fetch to `https://api<path>` that forwards the JWT and `traceparent`, with a **20 s wall-clock deadline** deliberately above api-app-1's 15 s DB connect timeout so the API's structured 503 wins over a BFF timeout.

Key routes: `/` (public landing), `/auth-test` (identity echo), `/api-ping` (BFF → `/api/health`), `/chat` (agent UI), `/review` (order-extraction human review gate).

### Chat (WebSocket) flow

1. `/chat` loader: `requireAccess()` → derive `conversationId = <principalKey>__<slug>` from `identity.sub`.
2. Browser opens a WebSocket via `createFlueClient({ baseUrl: origin + '/agent' })` → `client.agents.connect('chat', conversationId)`.
3. web-app-1's proxy re-verifies the JWT, forwards the upgrade over the `AGENT_1` binding, path unchanged (`/agent/agents/chat/<id>`).
4. agent-1's `route`/`websocket` gates run `verifyAccess` + the instance-id/principal match, then Flue routes into the **`Chat` Durable Object** (one DO instance per conversation; SQLite-backed state; WebSocket hibernation).
5. Inside the turn loop the agent calls Anthropic (`anthropic/claude-sonnet-4-5`, BYO `ANTHROPIC_API_KEY`) with the tool palette; tool calls execute against the DO-backed workspace or the codemode sandbox ([§7](#7-agent-platform-agent-1)).

### Order-extraction / human-review flow

```mermaid
flowchart LR
    review["/review page<br/>web-app-1"] -->|"POST /workflows/order-extraction"| proxy["proxy → agent-1"]
    proxy --> wf["order-extraction workflow<br/>202 + runId"]
    wf -->|"seed + unpdf parse + agent loop<br/>+ catalog validation"| row["ExtractionReview row<br/>status pending (via Hyperdrive)"]
    review -->|"poll /agent/runs/:id"| wf
    review -->|"GET/POST /reviews*  (BFF → api-app-1)"| api["api-app-1 reviews routes"]
    api -->|"resolve: race-safe update<br/>+ Score annotation"| row
```

Approving/correcting a review writes a feedback-loop `Score` annotation against the run's latest `AgentTrace` — human corrections become labeled data as a side effect.

### Run inspection

Flue's read-only `admin()` router is mounted at `/agent/admin` (`/agents`, `/runs`, `/runs/:runId`), JWT-gated in agent-1 and reachable through the front door. Workflow runs are polled at `/agent/runs/<runId>` (+ `/events`, `/stream`).

---

## 5. Data platform

### Postgres: Neon + Hyperdrive + Prisma

- **Ownership**: the environment stack creates a per-env Neon **project** (`ice-nine-<env>`, PROJECT mode, `protect: true`) via REST curl through `command.local.Command` (no bridged provider), or branches an external project (BRANCH mode when `neonProjectId`+`neonParentBranchId` config is set). Previews create a Neon **branch** `preview-<slug>` forked from the **staging** environment's branch.
- **Hyperdrive**: per-env `HyperdriveConfig` whose origin is the Neon **unpooled** endpoint (port 5432, db `neondb`) — Hyperdrive is the pooler at the edge.
- **Runtime access** (api-app-1, worker-app-1, agent-1 workflows): read `env.HYPERDRIVE.connectionString` → `pg.Pool` → `PrismaPg` adapter → `PrismaClient`. **Per request, never module scope** (module-scoped pools cause "Cannot perform I/O on behalf of a different request" and stale sockets after Neon suspends — live-caught). The `withDb(env, fn)` pattern in `apps/api-app-1/src/db.ts` bundles per-request client, `connectionTimeoutMillis`, pool teardown in `finally`, and structured 503s.
- **Migrations go direct to Neon, never through Hyperdrive** (edge pooling breaks transactional DDL). Prisma's `directUrl` (`DIRECT_URL`) is the migration path; `migrations.yml` reads both URLs from environment-stack outputs (masked) and runs `prisma migrate deploy`.
- **Local dev**: `hyperdrive[].localConnectionString` in each wrangler.jsonc short-circuits to the docker-compose Postgres (`postgresql://postgres:postgres@localhost:5432/ice_nine_dev`).

### Prisma data model (`packages/database/prisma/schema.prisma`)

| Model | Purpose |
| --- | --- |
| `User` | Basic identity row (unique email) |
| `AgentSession` | One archived agent run (chat instance or workflow run): version hash, git sha, model, status |
| `AgentTrace` | One turn: input/output messages, token counts, `otelTraceId` (unique per session+turn). Order by `createdAt`, not `index` |
| `WorkspaceSnapshot` | Per-(session, turn) workspace file snapshot — the seed for episode promotion |
| `Score` | Human / LLM-judge / exact-match annotation on a trace or eval result (0..1, optional correction) |
| `Dataset` / `DatasetItem` | Eval dataset per (agent, tier `production`\|`golden`); items are frozen episodes |
| `EvalRun` / `EvalResult` | One replay batch and its per-item outcomes (idempotent upsert per run+item) |
| `ExtractionReview` | Review-gate row per order-extraction run (pending → approved, corrections) |

### Object storage, KV, queues, DO storage

| Resource | Instances | Used by |
| --- | --- | --- |
| R2 `ice-nine-uploads-<env>` | per env + per preview; CORS for the front door; `temp/` lifecycle 7 d | api-app-1 uploads (presigned S3 PUT via `aws4fetch`, streamed ≤25 MB puts, keys namespaced `users/<sub>/…`) |
| R2 `ice-nine-agent-1-<env>` | per env + per preview | agent-1 workspace seeds (`workspace-seed/` prefix → `hydrateFromBucket`) |
| R2 `ice-nine-shared-logs` | one per account (shared stack) | Logpush archive ([§9](#9-observability)) |
| R2 `ice-nine-pulumi-state` | one per account (manual bootstrap) | Pulumi state backend over the S3 API |
| KV `ice-nine-cache-<env>` | per env + per preview | api/worker cache; SamplePipeline state records |
| KV `ice-nine-agent-1-<env>` | per env + per preview | agent-1 (reserved) |
| KV `ice-nine-shared-config` | one per account | shared config (reserved) |
| Queue `ice-nine-main-<env>` + `-dlq` | per env + per preview | the single work queue + dead-letter queue |
| DO SQLite (agent-1) | classes `FlueRegistry`, `Chat`, `PeriodicSummaryWorkflow`, `EvalRunWorkflow`, `OrderExtractionWorkflow` | Flue registry, per-conversation chat state, per-workflow run state. Migration tags v1→v6 are monotonic history — never delete a past tag |

---

## 6. Async processing

### The queue contract

One envelope shape flows through `ice-nine-main-<env>`:

```ts
{ type: string, payload: unknown, meta?: { traceparent?, tracestate?, enqueuedAt? } }
```

Producers: api-app-1 (`POST /workflow/dispatch`), scheduler (cron ticks), worker-app-1 (fan-out), agent-1 (declared, unused). **Sole consumer: worker-app-1** — batch ≤10 / 5 s, `max_retries: 3`, DLQ `ice-nine-main-<env>-dlq`. The `meta` field carries W3C trace context so producer → queue → consumer is one trace, across retries ([§9](#9-observability)).

`defineJob` (worker-app-1) gives each job a Zod schema + handler. Semantics:

- Zod-invalid or unknown-type envelopes are **acked immediately** (poison — retry can't help).
- Handler throw → `msg.retry({ delaySeconds: min(900, 30·2^attempts) })`; after 3 retries (4 deliveries) → DLQ.
- 15-minute wall per batch invocation; 128 KB max message (large payloads → R2 key).

| Job type | Purpose |
| --- | --- |
| `sample-job` | Demo + verification: logs, lazy `SELECT 1` via Hyperdrive; `poison: true` throws to exercise retry→DLQ |
| `process-document` | Reads an R2 object, records size to KV |
| `dispatch-followup` | Fan-out: `sendBatch` of N `sample-job`s |
| `agent-workflow-tick` | Cron relay: POST to agent-1 workflow via `AGENT_1` binding, ends at 202 admission |
| `sample-pipeline` | One-line shim → `SAMPLE_PIPELINE.create({params})` |

### Cron schedule (scheduler)

| Cron | Handler | Chain |
| --- | --- | --- |
| `0 9 * * *` | `daily-report` | enqueues `daily-report` → **no worker-app-1 handler — dropped** ([§15](#15-known-gaps--stale-doc-notes)) |
| `0 9 * * *` | `agent-workflow-tick` | → queue → worker-app-1 → agent-1 `periodic-summary` ✅ end-to-end |
| `*/30 * * * *` | `cleanup-stale-uploads` | enqueues `cleanup-stale-uploads` → **no handler — dropped** ([§15](#15-known-gaps--stale-doc-notes)) |
| `*/5 * * * *` | `metrics-tick` | no enqueue — reads `MAIN_QUEUE`/`MAIN_QUEUE_DLQ` `.metrics()` → `queue.backlog.*` gauges |

Previews set `triggers.crons: []` and `BYPASS_CRONS=true`; the scheduler also short-circuits when `INFR_ENV` starts with `preview-`. Every tick emits a `cron.heartbeat` gauge (feeds the missed-cron alert).

### The cron → queue → workflow relay

Long agent work must not run inside the 15-minute queue wall, so the queue job ends at *admission*:

```mermaid
sequenceDiagram
    participant S as scheduler (cron 0 9 * * *)
    participant Q as MAIN_QUEUE
    participant W as worker-app-1
    participant A as agent-1 (Flue)

    S->>Q: send agent-workflow-tick {workflow periodic-summary, meta.traceparent}
    Q->>W: batch delivery
    W->>A: AGENT_1.fetch POST /agent/workflows/periodic-summary
    A-->>W: 202 accepted + runId
    Note over W: job ends at admission — not bounded by the 15-min consumer wall
    Note over A: fiber-backed run continues durably in the workflow DO;<br/>poll GET /agent/runs/runId if the result is needed
```

Caveat: the queue path carries no CF Access JWT, so cron-relayed workflow runs 401 at `verifyAccess` until an internal-token path exists (known limitation, applies to `periodic-summary`'s cron trigger).

### Cloudflare Workflows (infra pipelines)

Distinct from Flue workflows: `SamplePipeline` (`apps/worker-app-1/src/workflows/sample-pipeline.ts`) is a `WorkflowEntrypoint` miniature embodying the correctness rules from [docs/workflows.md](./workflows.md) — checkpoint/IO step split, state-aware idempotency (KV record `sample-pipeline:<jobId>`, `created→fetched→done|failed`), conditional advances with lost-race stops, skip short-circuits, durable `mark-failed` step, small serializable step returns. Workflow steps have **unlimited wall time** with durable per-step retries; queue consumers/crons/DO alarms are hard-capped at 15 min.

Substrate decision guide (condensed): finishes <15 min at-least-once → **queue job**; multi-step/long/retry-per-stage → **Cloudflare Workflow**; stateful coordination / WebSockets / per-entity serialization → **Durable Object**; Linux processes → **Containers**; agentic LLM loops → **Flue on agent-1** (never hand-roll).

---

## 7. Agent platform (agent-1)

### Composition and build pipeline

Flue 0.9.2 mounted at `/agent` inside a 9-line Hono shell (`src/app.ts`). The hand-written `wrangler.jsonc` is the **source** config; `flue build --target cloudflare` scans `src/agents/` + `src/workflows/`, generates per-name DO classes, and emits `dist/ice_nine_agent_1/{index.js, wrangler.json}` which is what actually deploys (`wrangler deploy --cwd dist/...`). Because the env is resolved at **build** time (`CLOUDFLARE_ENV`), `wrangler deploy --env X` is ignored for agent-1 (and web-app-1's Vite build behaves the same way).

Middleware order in the shell: OTel root span (per-request invocation + flush) → CF Access gate on `/agent/admin*` → `admin()` mount → `flue()` mount at `/agent`. Side-effect imports register the GenAI observer and the archive observer ([§8](#8-feedback-loop-and-evals), [§9](#9-observability)).

### Surfaces

| Surface | Path (via front door) | Notes |
| --- | --- | --- |
| Chat agent `chat` | `/agent/agents/chat/:id` (WS + HTTP) | model `anthropic/claude-sonnet-4-5`; per-conversation `Chat` DO; JWT + instance-principal guard |
| `periodic-summary` workflow | `POST /workflows/periodic-summary` | R2 `workspace-seed/` hydration, single-shot prompt; HTTP + cron relay triggers |
| `order-extraction` workflow | `POST /workflows/order-extraction` | Seed → deterministic `unpdf` parse → agent loop → valibot schema → catalog validation → `ExtractionReview` row |
| `eval-run` workflow | `POST /workflows/eval-run` | Full agentic replay ([§8](#8-feedback-loop-and-evals)) |
| Admin | `GET /agent/admin/{agents,runs,runs/:id}` | read-only inspection |
| Run polling | `GET /agent/runs/:runId` (+ `/events`, `/stream`) | 202-then-poll pattern for all workflows |

### Tools and the codemode sandbox

Tool palette from `@ice-nine/agent-tools`: always-on `basicTools` (`Read`/`Write`/`Edit`/`Glob`/`Grep`/`LS`/`TodoWrite` over the workspace), `WebFetch` (Haiku extraction), `AskUserQuestion` (chat-only; rendered as structured UI by `/chat`), opt-in `WebSearch` (Brave, when `BRAVE_SEARCH_API_KEY` is set). Workflows get `basicTools` + `WebFetch` only.

The `code` tool (`src/connectors/cloudflare-shell.ts`) is the orchestration vehicle: `@cloudflare/shell`'s `Workspace` (DO-SQLite durable filesystem) + `@cloudflare/codemode`'s `DynamicWorkerExecutor` spawn a **per-call isolated Worker through the `LOADER` Worker Loader binding**; the LLM's `async () => {...}` snippet runs against a `state.*` workspace API with external `fetch`/`connect` disabled and no bash. The connector also exports `hydrateFromBucket(workspace, bucket)` for R2 seed hydration (remember `wrangler r2 object put --remote` when seeding real buckets).

Flue 0.9.2 constraint: user code cannot hook `extend`/`onStart`/`scheduleEvery`/`runFiber` — no per-agent background work without bypassing the generated entry. Workflow runs are fiber-*tracked*: a run interrupted by DO eviction is durably marked `errored` on next activation, never auto-resumed.

---

## 8. Feedback loop and evals

The feedback loop turns real usage into datasets, replays, and scores:

```mermaid
flowchart LR
    turns["Live chat turns +<br/>workflow runs"] -->|"archive observer<br/>(fire-and-forget)"| db["AgentSession / AgentTrace /<br/>WorkspaceSnapshot (Neon)"]
    db -->|"evals-console browse +<br/>Approve / Reject / Edit / Promote"| ds["Dataset / DatasetItem<br/>tier production"]
    fixtures["eval-fixtures/*.json"] -->|"sdlc evals seed"| dsg["Dataset / DatasetItem<br/>tier golden"]
    ds --> run["eval-run workflow:<br/>FULL agentic replay"]
    dsg --> run
    run -->|"exactMatch or pinned-Haiku judge<br/>PASS_THRESHOLD 0.7"| results["EvalRun / EvalResult / Score"]
    results --> console["evals-console dials +<br/>run detail (worst-first)"]
    review["/review corrections"] -->|"buildAnnotation"| db
```

- **Capture**: `registerArchiveObserver` (`@ice-nine/feedback-runtime`) is a second Flue `observe()` subscriber pairing `turn_request`/`turn_end` into one `AgentTrace` row per turn (+ `AgentSession` upsert, + hash-gated `WorkspaceSnapshot`). Writes over `HYPERDRIVE`, fire-and-forget with one retry; kill switch `ARCHIVE_ENABLED === 'true'`; skips compaction turns and anything inside `eval-run` (no feedback-on-feedback).
- **Version stamping**: `stamp-agent-versions.mjs` hashes each agent/workflow source + shared prompt into `src/generated/agent-versions.json` (committed) — every archive row and GenAI span says exactly which prompt+config produced it.
- **Replay**: `createEvalRunWorkflow` reruns whole episodes against the *current* agent config with real tools — chat history preloaded into an in-memory Flue `SessionStore`, workflows run under a wrapped context (BUCKET stripped, isolated namespaced workspace seeded from the frozen snapshot, optional transaction-rollback DB handle). Budgets: `EVAL_MAX_CASES` 50, `EVAL_TOKEN_BUDGET` 500 000, per-episode timeout 180 s; per-item failures record a zero-score result and the batch continues.
- **evals-console** (`apps/evals-console`): local-only, never deployed. Hono JSON API bound to `127.0.0.1:4400` (host allow-list + `Sec-Fetch-Site`/`Origin` CSRF guards) + Vite React 19 SPA on `:4401` proxying `/api`. Talks to Postgres **directly** via `DATABASE_URL` (no Hyperdrive). Sessions/trace browsing, per-turn annotate/promote, eval dials, run detail worst-first.

---

## 9. Observability

Three independent sinks; the OTLP one is fully gated and zero-cost when unconfigured.

```mermaid
flowchart LR
    subgraph fleet["All 5 Workers"]
        wrap["instrumentFetch / instrumentQueue / instrumentScheduled<br/>+ withSpan, emitLog, emitGauge"]
    end

    subgraph cx["Coralogix EU2  (ingress.eu2.coralogix.com)"]
        t["/v1/traces"]
        l["/v1/logs"]
        m["/v1/metrics"]
        al["Alerts: error rate P2,<br/>DLQ non-empty P1, missed cron P2"]
        gd["GenAI dashboard<br/>(applied via cx CLI)"]
    end

    wrap -->|"OTLP/HTTP JSON, batched per invocation,<br/>flushed via ctx.waitUntil"| t
    wrap --> l
    wrap --> m

    fleet -->|"dataset workers_trace_events"| lp["Account-level Logpush job<br/>30 s batches, ndjson"]
    lp --> r2["R2 ice-nine-shared-logs<br/>date-prefixed"]
    fleet --> wl["Workers Logs<br/>(native per-worker dashboards)"]
```

### Pipeline 1 — OTel → Coralogix (`packages/otel`)

Hand-rolled OTel core, **no `@opentelemetry/*` runtime deps**. Per invocation: `beginInvocation(env, ctx)` resolves config and creates an AsyncLocalStorage-scoped `Invocation` with a `TelemetryBuffer`; spans/logs/gauges accumulate; `finishInvocation` flushes via `ctx.waitUntil` — one batched POST per non-empty signal to `https://ingress.<CORALOGIX_DOMAIN>/v1/{traces,logs,metrics}` with `Authorization: Bearer <CORALOGIX_SEND_DATA_KEY>`. Resource attrs: `service.name`/`cx.subsystem.name` = `OTEL_SERVICE_NAME`, `cx.application.name` = `ice-nine-<INFR_ENV>`. Export failures are logged and dropped — telemetry never fails a request.

**No-op rule**: missing `CORALOGIX_SEND_DATA_KEY` *or* `OTEL_SERVICE_NAME` ⇒ `enabled: false` ⇒ every wrapper is a true no-op. Local dev and unconfigured forks pay zero cost. Sampling: `OTEL_TRACES_SAMPLE_RATE` (default 1) gates spans per invocation; logs/metrics gate on `enabled` only.

Per-app instrumentation:

| App | Instrumentation |
| --- | --- |
| web-app-1 | `instrumentFetch` on the front door; injects `traceparent` into `apiFetch` and the agent proxy |
| api-app-1 | Hono middleware (route/status attrs, `errorHandler` → `recordException`); stamps `queueMeta()` onto every `MAIN_QUEUE.send` |
| worker-app-1 | Per-message CONSUMER span (`withQueueMessageSpan`) parented on the producer's trace via `meta.traceparent`; `ice_nine.job.outcome` = `ok`/`retry`/`dlq-bound` |
| scheduler | `instrumentScheduled`; `cron.heartbeat` gauge each tick; `metrics-tick` → `queue.backlog.*` gauges |
| agent-1 | Hono root span + Flue `observe()` GenAI mapper (below) |

A dispatch → queue → consumer hop shares **one trace id, even across retries**, because the envelope's `meta.traceparent` travels with the message.

**GenAI spans** (agent-1, `src/observability.ts`): Flue events map to GenAI-semconv spans — `invoke_agent chat`, `chat <model>` (CLIENT; `gen_ai.request.model`, `gen_ai.usage.input_tokens/output_tokens/cache_read_tokens/cache_write_tokens/cost_total`, `ice_nine.prompt_version`), `execute_tool <name>`. Message content is captured only when `OTEL_GENAI_CAPTURE_CONTENT === 'true'` (off by default). Dual sink: HTTP path re-parents onto the active request span; the DO/WebSocket path (no ALS) flushes its own root trace — which matters because of the next pipeline's blind spot.

**Alerts** (environment stacks only, Pulumi-created when `CORALOGIX_API_KEY` is present): `[env] error rate high` (P2, >10 error/critical logs per 10 min), `[env] DLQ non-empty` (P1, `queue_backlog_messages{queue_name="dlq"} > 0`), `[env] cron heartbeat missing` (P2, no heartbeat for 30 min). No notification group wired — alerts land in the Coralogix UI. The GenAI dashboard JSON (`infra/lib/workers/genai-dashboard.json`: tokens, cost, DLQ, heartbeat widgets) is applied out-of-band via `cx dashboards create` — the bridged Terraform provider can't create content-JSON dashboards.

**Key provisioning**: each environment/preview stack mints its own Coralogix **Send-Your-Data key** (`coralogix.ApiKey`, presets `SendData`) as a stack output; CI extracts it (masked) and provisions it to all five Workers as the `CORALOGIX_SEND_DATA_KEY` secret at deploy time. Rotation = taint the Pulumi resource, `pulumi up`, redeploy.

### Pipeline 2 — Logpush → R2 (the durable archive)

`wrangler tail` **cannot** capture logs from DO hibernated-WebSocket handlers (i.e. Flue chat turns) — this pipeline is the answer. The `shared` stack creates one account-level `LogpushJob` (`ice-nine-workers-trace`, dataset `workers_trace_events`, ndjson, 30 s max batches) writing to `r2://ice-nine-shared-logs/{DATE}/`. Every Worker opts in with `logpush: true`. The job's S3 credentials come from a **Pulumi-minted, bucket-scoped account token** ("Workers R2 Storage Bucket Item Write" on exactly that bucket): access-key-id = token id, secret = SHA-256 hex of the token value. Minting requires the provider token to hold *Account API Tokens: Edit* + *Logs: Edit*.

### Pipeline 3 — Workers Logs

`observability.enabled: true` on every Worker keeps Cloudflare's native per-worker dashboards working. No configuration beyond the flag.

---

## 10. Infrastructure as code (Pulumi)

State backend: the `ice-nine-pulumi-state` R2 bucket over the S3-compatible API (`pulumi login s3://…?endpoint=<acct>.r2.cloudflarestorage.com&s3ForcePathStyle=true`; `AWS_*` creds are an R2 token; `PULUMI_CONFIG_PASSPHRASE` encrypts secrets). The state bucket itself is a manual bootstrap step (`sdlc bootstrap` automates it). Stack paths use the literal `organization/` segment (self-managed backend requirement).

```mermaid
flowchart TB
    state["R2 ice-nine-pulumi-state<br/>(state backend, manual bootstrap)"]

    global["global (×1 per client)<br/>Descope project + minted OIDC secret<br/>CF Access IdP · zone lookup"]
    shared["shared (×1 per account)<br/>shared-logs R2 + Logpush job<br/>minted R2 token · config KV"]
    env["environment (×3: dev/staging/production)<br/>Neon project + Hyperdrive · uploads R2+CORS<br/>cache KV · agent-1 R2+KV · queue+DLQ<br/>Access app · WAF rate limit · Coralogix key+alerts"]
    preview["preview (×N, one per PR)<br/>Neon branch off staging · Hyperdrive<br/>R2×2 · KV×2 · queue+DLQ · Access app · Coralogix key"]

    global -->|"StackReference: IdP id, root domain, zone"| env
    global -->|"StackReference"| preview
    env -->|"StackReference: Neon parent branch"| preview
```

**Ownership split — Pulumi owns resources, wrangler owns Workers.** Pulumi: data-plane resources, Access apps/policies, Descope project + IdP, Logpush, rate limits, Coralogix. wrangler: Worker code, per-Worker secrets, and the front-door custom domain ([§2](#2-runtime-topology-and-reachability)). Pulumi never runs `wrangler secret put`.

Reusable factories (`infra/lib/workers/`): `access.ts` (self-hosted app + allow policy; omitting `allowedGroupIds` admits any IdP-authenticated user), `neon.ts` (REST via `command.local.Command`, bash-pinned; PROJECT mode `protect: true`), `descope.ts` (official provider + `DescopeAccessKey` dynamic resource minting the OIDC client secret), `queues.ts`, `r2.ts` (bucket + optional CORS + `temp/` lifecycle), `ratelimit.ts` (zone `http_ratelimit` ruleset), `coralogix.ts` (send-data key + alerts + dashboard attempt; entirely gated on `CORALOGIX_API_KEY`).

Naming (`infra/lib/naming.ts`): `ice-nine-<kind>-<env>` and `ice-nine-preview-<slug>-<kind>`; front door `<env>.<rootDomain>` (prod `app.<rootDomain>`, previews `<slug>.<rootDomain>`).

### Multi-env wrangler config (`__preview_template`)

Wrangler env blocks don't inherit, so every per-env binding is restated in full. Each `apps/*/wrangler.jsonc` carries a commented `__preview_template:start/end` block; at preview-deploy time `sdlc generate-wrangler-env` substitutes `{{SLUG}}`, `{{HYPERDRIVE_ID}}`, `{{R2_BUCKET}}`, `{{KV_NAMESPACE_ID}}`, `{{QUEUE_NAME}}`, `{{API_AUD}}`, … from Pulumi stack outputs and writes a real `env.<slug>` block (ephemeral, CI working dir only). Don't touch the marker comments — the generator's regex requires them exactly.

---

## 11. Environments and delivery lifecycle

### The git-tag deployment model

- **`latest` tag** — moved to HEAD on every merge to `main` that changes deployable services; immediately deployed to **dev**.
- **`prod` tag** — moved by `promote-to-prod.yml` after a successful production deploy. Promotion diff = `sdlc detect-changes <prod-sha>` so only changed services redeploy.
- `deploy.yml` is the single reusable deploy engine: `pulumi up` on the environment stack → migrations → per-app wrangler deploys (parallel, each gated on the change filter) → system tests (dev only). Production runs gate on the GitHub `production` environment.

### Preview lifecycle (per PR)

`pull_request.yml` drives it end-to-end:

1. **Open/sync** → slug from `sdlc preview <branch>` (DNS-safe, ≤22 chars) → `sdlc preview create --pr N --slug <slug>`: Neon branch `preview-<slug>` forked from staging → `pulumi up organization/ice-nine-preview/<slug>` → `generate-wrangler-env` per app → **dependency-ordered deploys** (api → agent → worker → scheduler → web; service bindings must reference existing Workers, error 10143 otherwise) → agent secrets from CI env (empty values skipped) → sticky PR comment with the front-door URL.
2. **Close** → `sdlc preview delete`: wrangler delete per app (reverse order) → `pulumi destroy` + `stack rm` → Neon branch drop.
3. **Nightly sweep** (`cleanup-previews.yml`, 00:00 UTC): cross-references `pulumi stack ls` with open PRs; destroys orphans older than 24 h.

Each preview is a full copy: own Hyperdrive, R2×2, KV×2, queue+DLQ, Coralogix key, CF Access app on `<slug>.<rootDomain>` (shared global Descope IdP). Previews run no crons and don't get the optional agent secrets treated as prod-only.

---

## 12. CI/CD reference (`.github/workflows/`)

| Workflow | Trigger | Does |
| --- | --- | --- |
| `build-and-test.yml` | push (all branches) | Path-filtered per-app build + `test:ci` + `wrangler deploy --dry-run`; verifies the committed `sdlc` bundle is in sync; Slack notify on failure |
| `pull_request.yml` | PR events + merge_group | Preview create/update/delete; on merge to main: move `latest` tag → call `deploy.yml` (dev) |
| `deploy.yml` | `workflow_call` | The deploy engine: pulumi-up → migrations → app deploys → dev system tests. Publishes stack outputs (with secrets, masked) as a short-lived artifact consumed by the app-deploy jobs |
| `deploy-manually.yml` | manual | `deploy.yml` for any env/app/version |
| `promote-to-prod.yml` | manual | Diff `prod..latest` → rebuild-deploy changed services to production (or pin exact wrangler versions via rollback) → move `prod` tag |
| `migrations.yml` | push to main touching `packages/database/**`; `workflow_call` | Reads DB URLs from stack outputs, `prisma migrate deploy` **direct to Neon** |
| `migrations-manually.yml` | manual | Wrapper around `migrations.yml` |
| `run-system-tests.yml` | call, manual, **daily 06:00 UTC** | Playwright against dev+production; CF Access JWT minted via Descope management SDK |
| `cleanup-previews.yml` | **nightly 00:00 UTC**, manual | Orphaned-preview sweep (24 h grace) |
| `implement-tickets.yml` | **nightly 00:00 UTC**, manual | Fetches Linear tickets (`sdlc fetch-claude-tickets`), runs headless Claude Code per ticket (matrix ≤3), opens PRs; failures move the ticket back to Todo |
| `claude-pr-comment.yml` | `@claude` PR comments (members only) | Headless Claude Code on the PR branch; commits + replies. CI files restored from main before running |
| `fix-security-alerts.yml` | **Mondays 06:00 UTC**, manual | Headless Claude Code `/fix_security_alerts` (Dependabot + code scanning), using a separate `CLAUDE_CODE_OAUTH_TOKEN` |

Composite actions: `setup` (pnpm 9 / Node 22 / Prisma generate), `pulumi-login` (R2 S3 backend), `detect-changes` (`sdlc detect-changes`), `wrangler-deploy-app` (generate env → deploy → secrets), `neon-branch`, `slack-notify`, `setup-claude`. Full secret inventory: `.github/SECRETS.md`.

---

## 13. Security posture

- **Single public surface**: one hostname, WAF-rate-limited, Access-gated; all backends private via service bindings; JWT re-verified at every hop ([§3](#3-edge-and-authentication)).
- **Secrets**: never in `vars` or code; wrangler secrets piped on stdin (non-interactive prompts silently upload *empty* secrets); CI provisioning skips empty values; Pulumi secrets encrypted with the passphrase in R2 state; `.dev.vars`/`.env*` gitignored and off-limits to agents (AGENTS.md security rules).
- **Least-privilege tokens**: the Logpush R2 token is scoped to one bucket; the CF API token's extra scopes (Account API Tokens: Edit, Logs: Edit) exist only for the shared stack; the security-alerts workflow deliberately uses a separate Claude OAuth token from the product `ANTHROPIC_API_KEY`.
- **Uploads**: keys namespaced per user `sub`, traversal-sanitized, 25 MB streamed cap, presigned URLs expire ≤60 min.
- **Agent sandbox**: codemode runs LLM-authored JS in per-call isolated Workers with network disabled; chat DO instances are principal-bound.
- **evals-console**: loopback-bound with host allow-list and CSRF guards, never deployed — it serves unauthenticated conversation data by design and must stay local.
- **DB**: migrations direct-to-Neon only; Neon projects `protect: true` against accidental `pulumi destroy`.

---

## 14. Local development

`pnpm dev` runs all five Workers via `concurrently` (ports in [§2](#2-runtime-topology-and-reachability)); service bindings resolve in-process, queues/R2/KV are miniflare-simulated (R2 ephemeral unless `.wrangler/state/` persistence is opted in). Postgres comes from docker-compose (`./scripts/start-postgres.sh`) through each app's `localConnectionString` — worker-app-1 won't start without it; the other four will. Always enter through **web-app-1 on :3001** to mirror production routing; protected routes 401 locally (no CF Access in front) while `/` and `/api-ping` render. Telemetry is off locally by default (no send-data key ⇒ OTel no-ops). agent-1 runs under `flue dev --target cloudflare`.

---

## 15. Known gaps / stale-doc notes

Verified at snapshot (`0d04cff`); fix or ignore knowingly. Two findings from this survey were fixed alongside it: the api-app-1 staging/production worker names (were `ice-nine-uploads-*`, breaking web-app-1's `API` binding targets) and the stale infra docs (Access groups that no longer exist; "previews fork from dev" — they fork from staging). Still open:

1. **Two dead cron chains**: `daily-report` (09:00) and `cleanup-stale-uploads` (every 30 min) enqueue message types worker-app-1 has no job for — the consumer acks and drops them as unknown types. Only `agent-workflow-tick` completes end-to-end.
2. **Cron-relayed workflows 401**: the queue path carries no CF Access JWT, so `periodic-summary`'s cron trigger dies at `verifyAccess` until an internal-token path exists.
3. **Worker-name suffix inconsistency**: production suffixes are `-prod` for web-app-1/agent-1/api-app-1 but `-production` for worker-app-1/scheduler (derived from the env key).
4. **Coralogix caveats**: alert PromQL metric/label names are unverified against live data; no notification group is wired (alerts are UI-only); `sdlc preview refresh` does not re-provision the telemetry key (only `preview create` does); the GenAI dashboard cannot be Pulumi-applied (bridged-provider dead end) and lives out-of-band via the `cx` CLI.

---

## Appendix A — Bindings matrix (dev env, canonical)

| Binding | web-app-1 | api-app-1 | worker-app-1 | scheduler | agent-1 |
| --- | --- | --- | --- | --- | --- |
| `ASSETS` (static) | ✅ | — | — | — | — |
| `API` → api-app-1 | ✅ | — | — | — | — |
| `AGENT_1` → agent-1 | ✅ | — | ✅ | — | — |
| `HYPERDRIVE` | — | ✅ | ✅ | — | ✅ |
| `BUCKET` (R2) | — | uploads | uploads | — | agent-1 |
| `KV` | — | ✅ | ✅ | — | ✅ |
| `MAIN_QUEUE` (producer) | — | ✅ | ✅ | ✅ | ✅ (unused) |
| `MAIN_QUEUE_DLQ` (producer, metrics-only) | — | — | — | ✅ | — |
| Queue consumer (`main`) | — | — | ✅ | — | — |
| `SAMPLE_PIPELINE` (Workflow) | — | — | ✅ | — | — |
| `LOADER` (Worker Loader) | — | — | — | — | ✅ |
| Durable Objects | — | — | — | — | `FLUE_REGISTRY` + Flue-emitted `Chat`, workflow classes |
| Crons | — | — | — | 3 (dev/staging/prod) | — |
| Route (custom domain) | ✅ front door | — | — | — | — |

All Workers: `nodejs_compat`, `workers_dev: false`, `logpush: true`, `observability.enabled: true`; api/worker/agent use `placement.mode: smart`.

## Appendix B — Configuration and secrets per Worker

**Common vars** (all five): `INFR_ENV`, `CORALOGIX_DOMAIN`, `OTEL_SERVICE_NAME`, `OTEL_TRACES_SAMPLE_RATE`. **Common secret**: `CORALOGIX_SEND_DATA_KEY` (optional — absent ⇒ telemetry off).

| Worker | Extra vars | Secrets |
| --- | --- | --- |
| web-app-1 | `PUBLIC_API_URL`, `CF_ACCESS_TEAM`, `CF_ACCESS_AUD` | — |
| api-app-1 | `CF_ACCESS_TEAM`, `CF_ACCESS_AUD`, `NODE_ENV` | `DESCOPE_PROJECT_ID`, `CLOUDFLARE_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (presigned uploads) |
| worker-app-1 | `NODE_ENV`, `BYPASS_CRONS` | — |
| scheduler | `NODE_ENV`, `BYPASS_CRONS` | — |
| agent-1 | `CF_ACCESS_TEAM`, `CF_ACCESS_AUD`, `OTEL_GENAI_CAPTURE_CONTENT`, `ARCHIVE_ENABLED`, `EVAL_MAX_CASES`, `EVAL_TOKEN_BUDGET`, `EVAL_EPISODE_TIMEOUT_MS` | `ANTHROPIC_API_KEY` (required), `BRAVE_SEARCH_API_KEY` (optional) |

CI-side secrets (Pulumi, Neon, Descope, Coralogix management, Slack, GitHub App, Claude) are inventoried in `.github/SECRETS.md`.
