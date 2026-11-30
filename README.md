# ice-nine

> A seed crystal for agentic codebases. It does not melt at room temperature.

## Why the name

Agents don't invent structure. They continue the structure they touch. Hand
one a repo with three half-finished ways to write a queue job and by Friday
there are six. Hand it one clean way and there is one, everywhere.

Garbage in, garbage everywhere. So the first chip matters more than anything
that comes after it. This repo is the first chip.

It was made for the usual reason: somebody was tired of the mud.

It comes with the usual warning. A seed doesn't care whether it is any good,
and it can't be called back once it is out — every flaw here crystallizes
into every project cloned from it. The bar for what goes in is set
accordingly. Carry it in a thermos.

## Philosophy

**The seed is the product.** Nothing here is scaffolding to throw away. Every
file is a pattern that will be copied a hundred times by something that never
gets tired and never asks why.

**One way to stack and lock.** Each common task has exactly one worked,
running example: one queue job shape (`defineJob`), one way to reach the
database (`withDb`), one long-running pipeline (`sample-pipeline`), one
realistic agent (`order-extraction`). Two ways to do a thing is a flaw in the
crystal, and flaws propagate.

**The lattice is code.** Agents follow working code more reliably than
written instructions, so the patterns live in code that runs, and
[`AGENTS.md`](./AGENTS.md) points at it rather than paraphrasing it.

**Don't hand it to a general.** The man who made the first chip never asked
what it would do once it got out. Here, anything irreversible is fenced:
agents never see a secret, databases are `protect: true`, and where the
stakes are real, the agent drafts and a human decides.

**Make it your own karass.** This is one working set of choices —
Cloudflare, Neon, Descope, Anthropic, Linear. Fork it and swap any of them.
The pattern is the point, not the vendor.

## How work moves

Busy, busy, busy.

**Every pull request gets its own San Lorenzo.** Opening a PR raises a small,
complete island: its own database branch, its own infrastructure, all five
Workers, its own login, its own hostname. Every push updates it. When the PR
closes, the island sinks, and a nightly sweep collects whatever was left
floating. Nobody provisions anything by hand, and many islands can be up at
once without touching each other. The change is judged there — running, not
as a diff.

**That is what makes the night shift possible.** Agents write code faster
than anyone can review it by reading; the only review that scales is watching
the change run. So: in the evening, move a batch of Linear tickets to *Ready
for Claude*. Overnight, GitHub Actions has an agent implement each one, a
second agent review and fix it in a fresh session, and every PR comes up on
its own island with its URL posted back to the ticket. In the morning you
walk through running environments. (`implement-tickets.yml` — see
[The overnight loop](#the-overnight-loop).)

**Ticket in, pull request out.** Agents never push to `main`. A PR and its
preview are the unit of work; a ticket an agent can't do well comes back
with questions instead of a guess.

**`AGENTS.md` is the wampeter.** Every agent — Claude Code, Cursor, Codex —
revolves around the same file. The process lives in the repo, not in anyone's
head or anyone's prompt.

**Nothing is clicked.** Pulumi owns every resource, wrangler owns every
deploy, and the `sdlc` CLI is the one path between them — the same path for a
human at a laptop, an agent in a terminal, and CI. That is what lets an
island be raised from nothing on every PR.

**Humans hold the thermos.** Required checks gate `main`. Production is a
promotion somebody chooses (`promote-to-prod.yml`), never a side effect of
merging.

**The agents it ships live by the same law.** Every real turn is archived,
every human correction becomes labeled data, and a prompt change is replayed
and scored against those cases before it is trusted.

Everything happens as it was supposed to happen. That is the point, and
also the warning.

## Example: from fork to your own product

Nothing in this repo is the product. The print-shop extraction agent, the
periodic summary, the sample pipeline, the example pages — they are the
first chip, there to be copied from and then thrown away. You bring a
different product; the agent builds it in the shape it finds here.

Say you want **a service that texts clinic patients about upcoming
appointments and lets staff confirm or reschedule**.

**1. Start your repo from the template.**

```bash
gh repo create my-clinic --template meirshal/ice-nine --private --clone
cd my-clinic
```

**2. Hand the agent your credentials through the environment, then start
it.** It never sees the values — it only runs the commands that use them
(see [`AGENTS.md`](./AGENTS.md) security rules).

```bash
export CF_BOOTSTRAP_TOKEN=…          # Cloudflare token with "Account API Tokens: Edit"
export NEON_API_KEY=…
export DESCOPE_MANAGEMENT_KEY=…
export PRODUCT_ANTHROPIC_API_KEY=…   # the key the product's agent (agent-1) will use
claude                                # or Cursor, Codex — they all read AGENTS.md
```

Name the product's key `PRODUCT_ANTHROPIC_API_KEY`, not `ANTHROPIC_API_KEY`:
Claude Code reads `ANTHROPIC_API_KEY` itself and would bill your coding
session to it. The agent uploads it to the right places (the agent-1 Worker
and the `ANTHROPIC_API_KEY` GitHub secret) under its real name.

**3. Let it bootstrap.**

> Bootstrap this project. Rename it from ice-nine to my-clinic. Cloudflare
> account `<account-id>`, zone `example.com`, front door on
> `clinic.example.com`, GitHub repo `<you>/my-clinic`. Bring up the global,
> shared, staging and dev stacks and deploy dev. Stop and tell me if
> anything needs a click in a dashboard.

It runs `sdlc bootstrap` (mints the project tokens, creates the state
bucket, pushes the CI secrets, turns on branch protection), the Pulumi
stacks, migrations, and the five deploys, in order — the README steps
below, done by the agent.

**4. Ask for the product.**

> We're building a clinic appointment-reminder service. Clinic staff log in
> and see today's appointments. A day before each one, the patient gets an
> SMS with confirm/reschedule links. Reschedule requests land in a queue
> for staff to approve. Treat everything that exists here as reference:
> copy the patterns, delete the examples we don't need, and keep the CI,
> previews and infrastructure. Write the plan first, then open a PR.

The agent maps your product onto patterns that already work, instead of
inventing new ones:

| Your product needs… | It copies… | …and then deletes |
| --- | --- | --- |
| Staff log in, see a dashboard | the front door + `requireAccess` loaders, the BFF `apiFetch` | the example landing, `/chat`, `/auth-test` pages |
| Appointments and patients in Postgres | `withDb` per-request clients, a Prisma model + migration | the extraction-review models |
| "A day before" reminders | cron → queue → `defineJob` (scheduler → worker-app-1) | `agent-workflow-tick`, the sample jobs |
| Sending SMS reliably, with retries | `defineJob` retry + DLQ; `sample-pipeline` if a send can take long | `sample-pipeline` once copied |
| Staff approve reschedules | the review card: agent/system drafts, a human decides | the print-shop `order-extraction` workflow |
| (if you want one) an assistant for staff | the Flue chat agent + tool palette | `periodic-summary`, the eval fixtures |

**5. Review it running.** The PR comes up on its own preview environment
— its own database, Workers, login and URL. Click through, comment
`@claude <change>` on the PR for follow-ups, merge when it's right. From
there, queue the next pieces as Linear tickets and let
[the overnight loop](#the-overnight-loop) build them while you sleep.

## What's in the box

A production-verified stack for full-stack applications on Cloudflare
Workers: a React SSR front door behind Cloudflare Access, an internal REST
API, an LLM chat agent with durable state and workflows, async job
processing, Postgres, and per-PR preview environments — all provisioned by
Pulumi and deployed by wrangler.

It assumes a **per-client deployment model**: each client (deployment) gets
its own subdomain of a shared zone (e.g. `demo.example.com` under
`example.com`), its own Descope auth project, and its own set of Pulumi
stacks. Isolation between clients is per-deployment — there is no in-app
tenant or group logic.

> **Working in this repo with an AI coding agent?** [`AGENTS.md`](./AGENTS.md)
> is the operating guide (commands, conventions, security rules). This README
> is the orientation + bootstrap guide.

### What it demonstrates

Each row is a capability you can study or extract independently. *Verified* = exercised end-to-end on a live Cloudflare deployment.

| Demonstrates | Where it lives | Verified | Take it if you want… |
| --- | --- | --- | --- |
| Single front-door **BFF**: one public Worker behind CF Access; backends reached via service bindings (no CORS, no public backend URLs) | `apps/web-app-1/workers/app.ts` + `routing.ts`, `infra/lib/workers/access.ts` | ✅ live (dev + preview) | one authenticated entry point fronting private services |
| **CF Access ⇄ Descope OIDC** federation, fully Pulumi-managed (project + minted OIDC client secret, zero console steps) | `infra/lib/workers/descope.ts`, `infra/src/global/index.ts` | ✅ live | SSO login without touching the IdP console |
| **Flue chat agent** on Durable Objects: streaming WebSocket chat, tool palette, codemode sandbox (Worker Loader) | `apps/agent-1`, `packages/agent-tools` | ✅ chat live; tools/codemode proven | an LLM agent on Workers with durable per-conversation state |
| **Durable workflows** (fiber-tracked runs) + HTTP/cron triggering | `apps/agent-1/src/workflows/`, `apps/scheduler`, `apps/worker-app-1` | ✅ proven e2e | long-running jobs beyond the 15-min queue wall |
| **Queues** consumer with typed jobs (Zod validation, exponential retry, DLQ) | `apps/worker-app-1/src/define-job.ts` + `jobs/` | ✅ proven | reliable async processing |
| **Postgres on Workers**: Pulumi-owned Neon project + Hyperdrive pooling + Prisma | `infra/lib/workers/neon.ts`, `packages/database` | ✅ live | a relational DB with edge connection pooling |
| **Per-PR preview environments**: Neon branch + full infra + 5 Workers + own auth + own subdomain, one sticky PR comment | `packages/dev-tools` (`sdlc` CLI), `infra/src/preview`, `.github/workflows/pull_request.yml` | ✅ ran live in CI | ephemeral full-stack environments per pull request |
| **wrangler-owned custom domains** — dissolves the IaC↔deploy ordering cycle (see [IaC § ownership](#the-ownership-split-pulumi-vs-wrangler)) | `routes: [{ pattern, custom_domain: true }]` in `apps/web-app-1/wrangler.jsonc` | ✅ live | hostnames + certs created at deploy time, no two-phase apply |
| **Durable observability**: account-level Logpush → R2 with a Pulumi-minted, bucket-scoped token | `infra/src/shared/index.ts` | ✅ live (batches verified) | logs that survive `wrangler tail`'s blind spots (incl. DO hibernation) |
| **Multi-env wrangler config without inheritance**: `__preview_template` blocks hydrated from Pulumi outputs | `packages/dev-tools/src/commands/generate-wrangler-env.ts` + every `apps/*/wrangler.jsonc` | ✅ live | per-env/per-PR bindings generated, not hand-copied |
| Radix + Tailwind **design system** with Storybook | `packages/design-system` | 🟡 builds; Storybook not exercised | a shared UI library across Workers apps |
| **Playwright system tests** with Descope token minting | `packages/system-tests` | 🔴 not executed | authenticated browser tests against CF Access |

## Architecture

```
                          Cloudflare edge
User ── HTTPS ──► CF Access (Descope OIDC) ── JWT ──► web-app-1  ◄─ single public Worker
                  <env>.<client-domain>               (RR v7 SSR, basename /)
                                                        │
                        ┌───────────────────────────────┼──────────────────┐
                        │ service bindings (private, in-process)           │
                        ▼                               ▼                  │
                   api-app-1                        agent-1                │
                   (Hono REST,                      (Flue: chat DO +      │
                    verifies fwd'd JWT)              workflows + codemode) │
                        │                               │                  │
             Hyperdrive │            R2 / KV / Queues   │                  │
                        ▼                               ▼                  ▼
                     Neon PG        worker-app-1 (queue consumer) ◄── scheduler (cron)
```

- **web-app-1** is the only Worker with a public hostname. It proxies `/agent/*` + `/workflows/*` to agent-1 (WebSocket preserved), handles `/logout`, and calls api-app-1 from loaders via `apiFetch` (forwards the CF Access JWT).
- **api-app-1** and **agent-1** have no public URL; they self-verify the forwarded JWT / trust their only callers.
- The chat UI lives at **`/chat`** (`/agent/*` is the proxied backend protocol path).
- Cron chain: `scheduler` → `MAIN_QUEUE` → `worker-app-1` → agent-1 workflow (via service binding), so queue jobs end at workflow *admission* and aren't bounded by the consumer wall.

Full system architecture with diagrams (topology, auth, data plane, async, agent platform, observability, IaC, CI/CD): [docs/architecture.md](./docs/architecture.md).

## The IaC (Pulumi)

### Stacks

State backend is an **R2 bucket via the S3 API** (no Pulumi Cloud). Stack names use the literal `organization/` org segment (required by the self-managed backend).

| Stack | Path | Instances | Owns |
| --- | --- | --- | --- |
| `global` | `infra/src/global` | one per client | Descope project + minted OIDC client secret (MANAGED mode) or hand-configured creds (MANUAL mode); CF Access OIDC identity provider; zone lookup |
| `shared` | `infra/src/shared` | one per account | logs R2 bucket, shared-config KV, **minted bucket-scoped R2 token**, account-level Logpush job (`workers_trace_events`) |
| `environment` | `infra/src/environment` | `dev` / `staging` / `production` | Neon project (PROJECT mode) or branch (BRANCH mode) + Hyperdrive; uploads R2 (+CORS); cache KV; agent-1 R2+KV; main queue + DLQ; **one** CF Access application on the front-door host |
| `preview` | `infra/src/preview` | one per PR (created/destroyed by `sdlc`) | Neon branch off the env project; per-PR Hyperdrive, R2×2, KV×2, queue+DLQ; per-PR CF Access application |

Cross-stack wiring is via `StackReference` — `environment` reads `global` (IdP id, root domain, zone); `preview` reads both `global` and `environment` (Neon parent branch/project).

Reusable factories live in `infra/lib/workers/`: `access.ts` (`createSelfHostedApp` — omit `allowedGroupIds` to admit any IdP-authenticated user), `neon.ts` (REST via `command.local.Command`, bash-pinned; PROJECT mode is `protect: true`), `descope.ts` (official provider + access-key dynamic resource), `queues.ts`, `r2.ts`.

### The ownership split (Pulumi vs wrangler)

**Pulumi owns resources; wrangler owns Workers.** Specifically:

- **Pulumi**: data-plane resources (Neon, Hyperdrive, R2, KV, Queues), CF Access apps/policies, the Descope project + IdP, Logpush.
- **wrangler**: Worker code, per-Worker secrets, **and the front-door custom domain** — declared as `routes: [{ pattern: "<host>", custom_domain: true }]` in `apps/web-app-1/wrangler.jsonc`. wrangler creates the domain (DNS record + certificate) *at deploy time, when the Worker is guaranteed to exist*.

That last point is deliberate: a Pulumi-managed `WorkersCustomDomain` requires the Worker script to already exist, forcing a two-phase apply and breaking one-shot preview provisioning. Moving the domain to the Worker's own config makes the ordering trivial: **`pulumi up` → `wrangler deploy`, once, in that order.** Don't move the domain back into Pulumi.

### Descope & Neon modes

- **Descope MANAGED** (default): set the `descopeManagementKey` secret config (a **company-scoped** management key) and Pulumi creates a per-client Descope project and mints the OIDC client secret via an access key. **MANUAL**: leave it unset and provide `descopeClientId`/`descopeClientSecret` for a hand-configured project.
- **Neon PROJECT mode** (default): leave `neonProjectId`/`neonParentBranchId` unset and Pulumi creates a per-env Neon project (`protect: true` — deleting requires an explicit `pulumi state unprotect`). **BRANCH mode**: set both to branch off an externally-owned project.

### Cloudflare API token permissions

The token used by Pulumi/wrangler/CI (`CLOUDFLARE_API_TOKEN`) needs, beyond the usual Workers/R2/KV/Queues/Hyperdrive/DNS/Access edit scopes:

| Permission | Needed for |
| --- | --- |
| Account → **Account API Tokens: Edit** | `shared` stack mints the Logpush R2 token |
| Account → **Logs: Edit** | creating the Logpush job |

> The dashboard token editor **replaces** the permission list on save — re-check existing permissions after any edit.

### Stack configuration reference

Set per stack in `infra/src/<stack>/Pulumi.<name>.yaml` (secrets via `pulumi config set --secret`, value piped on stdin — never on the command line):

| Stack | Key | Notes |
| --- | --- | --- |
| global | `accountId` | Cloudflare account id |
| global | `rootDomain` | the **client** domain, e.g. `demo.example.com` |
| global | `zoneName` | the registered zone owning `rootDomain` (defaults to `rootDomain`) |
| global | `cfAccessTeam` | Zero Trust team slug |
| global | `descopeProjectId` | auth context for the management key (MANAGED) or the project itself (MANUAL) |
| global | `descopeManagementKey` *(secret)* | company-scoped; presence selects MANAGED mode |
| shared | `accountId` | |
| environment | `accountId`, `globalStackRef` | ref = `organization/ice-nine-global/global` |
| environment | `neonProjectId` + `neonParentBranchId` *(optional)* | both set → BRANCH mode |
| preview | *(set by `sdlc preview create`)* | `accountId`, `globalStackRef`, `envStackRef`, `prNumber` — from CI env vars |

Hostname scheme (`infra/lib/naming.ts`): front door is `<env>.<rootDomain>` (prod: `app.<rootDomain>`); previews are `<slug>.<rootDomain>`.

## Starting a new project from this template

### 0. Accounts & tools

Cloudflare (**Workers Paid** — agent-1 needs Worker Loaders), Neon, Descope, Anthropic, GitHub. Locally: Node 22 (`.nvmrc`), pnpm 9, Docker (local Postgres), `pulumi`, `gh`.

### 1. Clone and rebrand

```bash
git clone <this-repo> my-project && cd my-project
```
Then make it yours: replace the `ice-nine` prefix everywhere with your project's name — `PROJECT_PREFIX` in `infra/lib/naming.ts`, the `ice-nine-*` worker names in `apps/*/wrangler.jsonc`, the `@ice-nine/*` package scope, and the Pulumi project names. They must stay in sync (service bindings and CI reference the literal names), so do it as one search-and-replace: `git grep -l -e ice-nine -e ice_nine | xargs perl -pi -e 's/ice-nine/my-project/g; s/ice_nine/my_project/g'`, then `pnpm install`.

### 2. One-time bootstrap (state backend + credentials) — automated

One manual credential, then one command. Create a **bootstrap token** in the dashboard (My Profile → API Tokens) with the single permission **Account → Account API Tokens: Edit** — this step is irreducible: CLI OAuth sessions cannot mint tokens, and API-minted tokens cannot manage other tokens (Cloudflare error 1001). Then:

```bash
pnpm install && pnpm --filter @ice-nine/dev-tools build
export CF_BOOTSTRAP_TOKEN=<the token>          # never on argv, never committed
export NEON_API_KEY=<neon key>                 # optional here; can be added to the file later
node packages/dev-tools/bin/sdlc.js bootstrap \
  --account-id <account-id> --zone <your-zone> \
  --gh-repo <owner/repo>                       # optional: creates the repo if missing (private;
                                               #   --gh-public to flip), wires origin + pushes,
                                               #   configures `main` branch protection (required
                                               #   checks), and pushes the CI secret set
```

With `--gh-repo`, bootstrap also configures **`main` branch protection** — the same required status checks we enforce on the template (`track-changes`, `lint`, the five `build-*` jobs, and `spawn-preview`), with `strict` up-to-date checks and admin enforcement — so every new fork inherits the setup automatically. This needs **GitHub Team/Pro for a private repo (or a public repo)**; on the free plan the GitHub API returns 403 and bootstrap logs a warning and continues (configure it by hand once the plan supports it).

The command preflights (resolves every permission group + the zone; fails early), then mints the **project token** with the exact permission set (no dashboard editor to silently drop permissions), creates the **Pulumi-state bucket**, mints the **bucket-scoped state token** and the **Logpush R2 token** (S3 pairs derived: access-key-id = token id, secret = sha256 of value), and writes `scripts/dev-credentials.sh` (mode 0600, gitignored). `--dry-run` previews without minting. When it finishes, delete the bootstrap token in the dashboard (or pass `--revoke-bootstrap-token <id>`), then:

```bash
source scripts/dev-credentials.sh
pulumi login "s3://ice-nine-pulumi-state?endpoint=<account-id>.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true"
```

> The `shared` stack consumes the Logpush pair via the `LOGPUSH_R2_*` env vars from that file — API-minted project tokens can't auto-mint it (error 1001), so bootstrap does.

### 3. Configure and apply the stacks

Fill the config values from the [reference table](#stack-configuration-reference), then:

```bash
pnpm install
pulumi up --stack organization/ice-nine-global/global      --cwd infra/src/global
pulumi up --stack organization/ice-nine-shared/shared      --cwd infra/src/shared
pulumi up --stack organization/ice-nine-environment/dev    --cwd infra/src/environment
```

Note the `dev` stack outputs — `accessAppAud`, `hyperdriveId`, `kvId`, `agentOneKvId`, bucket + queue names.

### 4. Point the Workers at the new resources and deploy

1. In `apps/*/wrangler.jsonc`, replace the `REPLACE_ME_*` / placeholder values in the top-level (dev) blocks with the stack outputs: Hyperdrive id, KV ids, `CF_ACCESS_TEAM`, `CF_ACCESS_AUD`, and web-app-1's front-door `routes` pattern (your `<env>.<rootDomain>`). (CI does this automatically via `sdlc generate-wrangler-env`; for the first manual bring-up you edit the dev block once.)
2. Deploy in **dependency order** (service bindings must reference existing Workers):
   ```bash
   pnpm --filter @ice-nine/api-app-1    run deploy
   pnpm --filter @ice-nine/agent-1      run deploy   # flue build + wrangler deploy
   pnpm --filter @ice-nine/worker-app-1 run deploy
   pnpm --filter @ice-nine/scheduler    run deploy
   pnpm --filter @ice-nine/web-app-1    run deploy   # creates the custom domain
   ```
3. Run migrations against Neon (direct, not through Hyperdrive): `DATABASE_URL=<pooled-url from stack outputs> pnpm migrate`.

### 5. Worker secrets

```bash
# pipe the value — interactive prompts under some shells read empty stdin and
# silently upload an EMPTY secret (the agent then fails with a generic error):
pbpaste | tr -d '\r\n' | pnpm --filter @ice-nine/agent-1 exec \
  wrangler secret put ANTHROPIC_API_KEY --name ice-nine-agent-1
```
Optional: `BRAVE_SEARCH_API_KEY` (enables the agent's WebSearch tool).

### 6. CI (GitHub secrets)

| Secret | Purpose |
| --- | --- |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | wrangler + Pulumi provider |
| `R2_PULUMI_STATE_ACCESS_KEY_ID`, `R2_PULUMI_STATE_SECRET_ACCESS_KEY` | Pulumi state backend |
| `PULUMI_CONFIG_PASSPHRASE` | decrypts secret config in state |
| `NEON_API_KEY` | Neon REST (branches/projects) |
| `ANTHROPIC_API_KEY` | provisioned onto agent-1 in deploys/previews |
| `DESCOPE_PROJECT_ID`, `DESCOPE_MANAGEMENT_KEY` | global stack in CI deploys |
| `BRAVE_SEARCH_API_KEY` *(optional)*, `SLACK_TOKEN` *(optional)* | agent WebSearch; failure notifications |
| `INTERNAL_TRIGGER_TOKEN` *(optional)* | lets the daily cron start agent-1's `periodic-summary` workflow (`openssl rand -hex 32 \| gh secret set INTERNAL_TRIGGER_TOKEN`) |
| `GH_APP_ID`, `GH_APP_PRIVATE_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, `LINEAR_API_KEY` *(optional)* | the [overnight loop](#the-overnight-loop) and the other Claude bot workflows |

With these set, opening a PR provisions a full preview environment and comments its URL; `deploy.yml` handles env deploys. The full list, with which workflow uses each secret, is in [`.github/SECRETS.md`](./.github/SECRETS.md).

**Scheduled workflows are off until you opt in.** The nightly overnight loop, the nightly preview-orphan sweep, the daily system tests and the weekly security-alert fixer only run on their timers when the repo variable `ENABLE_SCHEDULED_WORKFLOWS` is `true` (`gh variable set ENABLE_SCHEDULED_WORKFLOWS --body true`). Until then they run only when triggered by hand, so a fresh fork costs nothing while it sits idle.

### 7. Verify

Open `https://dev.<rootDomain>` → Descope login → the app renders. `/chat` → the agent answers. `/api-ping` → 200. Log batches appear in the `ice-nine-shared-logs` bucket.

## Local development

```bash
nvm use && pnpm install
./scripts/start-postgres.sh     # docker postgres :5432 (worker-app-1 needs it)
pnpm migrate:dev
pnpm dev                        # all 5 Workers via concurrently
```

The front door is **web-app-1 on <http://localhost:3001>** — `/` and `/api-ping` work unauthenticated; `/chat` and `/auth-test` return 401 locally (no CF Access in front). Hit api-app-1 directly on `:8000` for backend work. Ports: web 3001 · api 8000 · worker 8789 · scheduler 8790 · agent 8791.

## Repo layout

```
apps/
  web-app-1/      # PUBLIC front door: RR v7 SSR + /agent proxy + BFF (workers/app.ts, routing.ts)
  api-app-1/      # internal Hono REST API (verifies forwarded CF Access JWT)
  agent-1/        # internal Flue agent: chat DO, periodic-summary workflow, codemode sandbox
  worker-app-1/   # queue consumer (defineJob: Zod + retry + DLQ)
  scheduler/      # cron producer → MAIN_QUEUE
packages/
  agent-tools/    # agent tool palette (Read/Write/Edit/Glob/Grep/LS/TodoWrite/WebFetch/WebSearch/AskUserQuestion)
  common/         # structured JSON logger
  database/       # Prisma schema + createPrismaClient(env) over Hyperdrive
  design-system/  # Radix + Tailwind components, Storybook
  dev-tools/      # `sdlc` CLI: preview create/delete/refresh, generate-wrangler-env, detect-changes, neon
  system-tests/   # Playwright + Descope test-token minting
infra/
  src/{global,shared,environment,preview}/   # the four Pulumi stacks
  lib/workers/                               # access / neon / descope / queues / r2 factories
.github/workflows/  # build-and-test, pull_request (previews), deploy, migrations, cleanup-previews, ...
scripts/            # dev-credentials.example.sh, start-postgres, agent-cli, ...
```

## Preview environments (per PR)

`pull_request.yml` → `sdlc preview create --pr N --slug <branch-slug>`:

1. Neon branch `preview-<slug>` forked from the **staging** environment's branch (the preview stack's `envStackRef` points at staging).
2. `pulumi up organization/ice-nine-preview/<slug>` — Hyperdrive, R2×2, KV×2, queue+DLQ, CF Access app on `<slug>.<rootDomain>`.
3. `sdlc generate-wrangler-env` hydrates each app's `env.<slug>` block from stack outputs (`__preview_template` markers — don't remove them).
4. Workers deploy in dependency order; web-app-1's deploy creates the preview custom domain; agent secrets are provisioned from CI env.
5. Sticky PR comment with the URL. On PR close: workers deleted (reverse order), stack destroyed, Neon branch dropped. A nightly sweep destroys orphans.

## The overnight loop

`implement-tickets.yml` runs nightly once scheduled workflows are enabled (see [CI](#6-ci-github-secrets)), and on demand via `workflow_dispatch`:

1. **Fetch** — `sdlc fetch-claude-tickets` reads every Linear ticket in the *Ready for Claude* state (optionally one team, via the `LINEAR_TEAM_ID` repo variable).
2. **Implement** — per ticket, up to three in parallel, Claude Code runs [`/implement_linear_ticket`](./.claude/commands/implement_linear_ticket.md): branch, implement following `AGENTS.md`, type-check + lint + test, open a PR. A ticket it can't do well gets questions on the ticket and goes back to *Todo* instead.
3. **Review** — a fresh session runs [`/review_and_fix_pr`](./.claude/commands/review_and_fix_pr.md): reviews the diff against the ticket, fixes real problems, waits for the PR checks, and posts the preview URL back to the ticket.
4. **Preview** — because the PR is opened with a GitHub App token (not `GITHUB_TOKEN`), `pull_request.yml` fires and raises the PR's preview environment.

It needs a GitHub App installed on the repo (contents + pull requests read/write; Dependabot alerts read/write for the security-alerts workflow), `GH_APP_ID` + `GH_APP_PRIVATE_KEY`, a `CLAUDE_CODE_OAUTH_TOKEN` (`claude setup-token` — deliberately separate from the product's `ANTHROPIC_API_KEY`), and `LINEAR_API_KEY`. The Linear team needs the states *Ready for Claude*, *In Progress*, *In Review* and *Todo*. Without the secrets, the workflow skips with a warning rather than reporting a green run that did nothing.

Follow up on any PR by commenting `@claude <instruction>` (`claude-pr-comment.yml`). Using GitHub Issues, Jira or something else instead of Linear means swapping `fetch-claude-tickets` and the two commands — that's the intended kind of fork.

## Security alerts fix themselves (mostly)

`fix-security-alerts.yml` runs weekly (once scheduled workflows are enabled) and on demand. Claude Code runs [`/fix_security_alerts`](./.claude/commands/fix_security_alerts.md):

1. Reads open **Dependabot** and **code-scanning** alerts through the REST API. It refuses to run if the GitHub App can't see Dependabot alerts — a permission gap otherwise reads as "zero alerts".
2. Fixes them on a `security/fix-alerts-<date>` branch with the smallest safe upgrade (pnpm overrides where a transitive dependency is the culprit), never crossing a major version just to silence an alert.
3. Runs `pnpm type-check` and `pnpm test`, then opens a PR with three sections: **Fixed**, **Dismissed** (with the reason), **Needs human review**. It never merges.

The PR gets a preview environment like any other, so a dependency bump is reviewed running. It relies on **Dependabot alerts being on**, which new repos (and copies of this template) start without; `sdlc bootstrap --gh-repo` turns them on. Needs the same GitHub App (plus *Dependabot alerts: read & write*) and `CLAUDE_CODE_OAUTH_TOKEN` as the overnight loop; `LINEAR_API_KEY` is optional (it files a ticket when present).

## Gotchas the code already encodes (don't re-learn these)

- **`wrangler tail` cannot see Durable Object hibernated-WebSocket logs.** That's what the Logpush→R2 pipeline is for. Also: each Worker must set `logpush: true` (all five do).
- **Empty-secret trap**: non-interactive `wrangler secret put` reads empty stdin and uploads an empty string. Always pipe the value (see step 5); the `sdlc` secret provisioning skips empty env vars for this reason.
- **Vite/flue apps resolve their target env at *build* time** (`CLOUDFLARE_ENV`), and emit a `.wrangler/deploy/config.json` redirect — `wrangler deploy --env` is silently ignored for them. The `sdlc` deploy handles this; don't hand-roll it.
- **Deploy order matters**: Cloudflare rejects a deploy whose service binding targets a nonexistent Worker (code 10143).
- **wrangler env blocks don't inherit** — every per-env binding is restated; the `__preview_template` mechanism generates them.
- **Migrations go direct to Neon**, never through Hyperdrive (edge pooling breaks transactional DDL).
- The Neon curl commands pin `bash` (Ubuntu's `/bin/sh` is dash and rejects `pipefail`).

## License

[MIT](./LICENSE).
