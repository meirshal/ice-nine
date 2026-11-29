# AGENTS.md

This file is the primary guidance for AI coding agents (Claude Code, Cursor, Codex, and others) working in this repository. Tool-specific entrypoints (e.g. CLAUDE.md) should just point here.

## Security Rules (MANDATORY)

### Credential Handling

- **NEVER read .env files** (`.env`, `.env.local`, `apps/*/.dev.vars`) — not with `cat`, `head`, `Read`, `python`, or any other method.
- **NEVER read** `~/.cloudflare/credentials`, `~/.config/cloudflare/`, `~/.config/pulumi/credentials.json`, `~/.config/neonctl/`, or any file under `~/.aws/`.
- **NEVER echo or display** the value of any environment variable containing secrets.
- **NEVER inline credentials** in commands (e.g., `CLOUDFLARE_API_TOKEN=abc123 wrangler deploy`).
- To check whether a secret is set: `test -n "$VAR_NAME" && echo "set" || echo "not set"`.
- To know what env vars a Worker expects, read `wrangler.jsonc` + the Worker's `Env` type — not `.dev.vars`.

### Wrangler / Cloudflare CLI

- **NEVER** use `wrangler secret put NAME --value <literal>` — if the value would be exposed in shell history. Always use the interactive prompt form (`wrangler secret put NAME`) and let the CLI read stdin, OR ask the user to run it themselves via the `!` prefix.
- **NEVER** modify `~/.config/wrangler/config/default.toml` directly.
- **NEVER** run `wrangler login` non-interactively or print the resulting OAuth token.
- For `wrangler tail`, `wrangler dev`, `wrangler deploy --dry-run`, etc.: safe — these do not expose secret material.

### Pulumi

- **NEVER** run `pulumi config set --secret <key> <literal-value>` with the value in the command line.
- **NEVER** echo `pulumi stack output --show-secrets` results back to the user.
- **NEVER** modify `~/.config/pulumi/credentials.json` or the R2 backend config.
- `pulumi preview` and `pulumi stack output` (without `--show-secrets`) are safe.

### Commands That Need Secret Environment Variables

If a command requires a credential (`CLOUDFLARE_API_TOKEN`, `NEON_API_KEY`, `DESCOPE_MANAGEMENT_KEY`, `R2_*`, etc.):

- **Do NOT** ask the user for the value or try to read it from `.env.local`.
- **Do NOT** try to set env vars via `! export` — it runs in a child shell and has no effect on subsequent calls.
- **Ask the user to run the entire command themselves** via the `!` prefix:

  ```
  This command needs CLOUDFLARE_API_TOKEN which I don't have access to.
  Please run it directly:

  ! CLOUDFLARE_API_TOKEN=$YOUR_TOKEN pnpm --filter @ice-nine/api-app-1 deploy --env dev
  ```

- The command output flows back into the conversation — you can use the results without ever seeing the secret.
- For secrets needed across many commands, the user should `export` them before launching Claude Code: `export CLOUDFLARE_API_TOKEN=xxx && claude`.

### When a Cloudflare / Pulumi command fails with permission errors

If a Cloudflare API call returns `Authentication error` / `code 10000` or Pulumi fails with `permission denied`:

1. **Do NOT retry** the same command — it will fail again.
2. **Explain to the user** what the command does and why it's needed.
3. **Show the exact command** they should run manually.
4. **Suggest the `!` prefix** so the command runs in their own shell with full privileges.
5. **Wait for the user** to provide the output before continuing.

## Monorepo Architecture

pnpm workspace. For orientation (what the template demonstrates, IaC model, new-project bootstrap) see [README.md](./README.md); this file is the working guide.

### Apps (`apps/*`) — five Cloudflare Workers

The `gateway` Worker was removed. **web-app-1 is the single public front door**
(behind one CF Access app): it proxies `/agent/*` + `/workflows/*` to agent-1
and calls api-app-1 from its loaders, both over private service bindings.
api-app-1 and agent-1 have **no public URL** (BFF topology). There is no
group-based routing — any user who authenticates via the client's Descope
project may use the app (isolation is per Descope project, one per client).

| App            | Worker name                | Trigger                | What it does                                                            |
| -------------- | -------------------------- | ---------------------- | ----------------------------------------------------------------------- |
| `web-app-1`    | `ice-nine-web-app-1`     | `fetch`                | **Single public front door.** React Router v7 framework-mode SSR app (basename `/`). Intercepts `/agent/*` + `/workflows/*` in `workers/app.ts` and proxies them to agent-1 (`AGENT_1` service binding, WS preserved); handles `/logout`/`/signout`; calls api-app-1 via the `API` binding, forwarding the CF Access JWT (`app/lib/api.server.ts`). Chat UI lives at `/chat`. |
| `api-app-1`    | `ice-nine-api-app-1`     | `fetch`                | Hono v4 REST API on Workers. **Internal only** — reached via web-app-1's `API` service binding; verifies the forwarded CF Access JWT. `/health` is public. |
| `worker-app-1` | `ice-nine-worker-app-1`  | `queue`                | Queues consumer. Preserves `defineJob` (Zod validation + exponential retry + DLQ at `max_retries: 3`). |
| `scheduler`    | `ice-nine-scheduler`     | `scheduled` (cron)     | Cron Triggers Worker. Each cron entry enqueues an envelope onto `MAIN_QUEUE` for `worker-app-1` to execute. |
| `agent-1`     | `ice-nine-agent-1`       | `fetch` (DOs)          | Flue 0.9.x chat agent over WebSocket (`createAgent` factory at `src/agents/chat.ts`) + `periodic-summary` workflow at `/workflows/periodic-summary` (HTTP triggered + cron via `apps/scheduler` → `MAIN_QUEUE` → `apps/worker-app-1`). Built with `flue build --target cloudflare` (the CLI generates DO classes `Chat` / `PeriodicSummaryWorkflow` extending the `agents` SDK `Agent` base; workflow runs are fiber-tracked — interrupted runs are durably marked `errored`, not resumed). `flue()` mounted at `/agent` inside a minimal Hono shell at `src/app.ts`. BYO Anthropic via `ANTHROPIC_API_KEY` secret. Tool palette from `@ice-nine/agent-tools`: `Read`/`Write`/`Edit`/`Glob`/`Grep`/`LS`/`TodoWrite` (always-on `basicTools`), `WebFetch` (Haiku extraction, uses `ANTHROPIC_API_KEY`), `AskUserQuestion` (chat-only), and `WebSearch` (Brave, opt-in via `BRAVE_SEARCH_API_KEY`). Plus the codemode `code` tool from `src/connectors/cloudflare-shell.ts` (`@cloudflare/shell` `Workspace` + `@cloudflare/codemode` `DynamicWorkerExecutor` over the `LOADER` Worker Loader binding) for multi-step orchestration. |

### Packages (`packages/*`)

| Package                       | Purpose                                                                          |
| ----------------------------- | -------------------------------------------------------------------------------- |
| `@ice-nine/common`          | Structured JSON logger (`info`/`warn`/`error` with fixed text + `data` meta)     |
| `@ice-nine/database`        | Prisma schema + `createPrismaClient(env)` using `@prisma/adapter-pg` against `env.HYPERDRIVE` + Neon branch CLI |
| `@ice-nine/design-system`   | Radix UI + Tailwind component library, Storybook                                 |
| `@ice-nine/dev-tools`       | `sdlc` CLI bundled to `bin/sdlc.js` via esbuild                                  |
| `@ice-nine/system-tests`    | Playwright + Descope Management SDK token minting                                |
| `@ice-nine/infra`           | Pulumi: `global`, `shared`, `environment` (dev/staging/prod), `preview` stacks   |
| `@ice-nine/feedback`        | Feedback-loop core: turn pairing (`turn_request`/`turn_end` → one row), exact-match + pinned-Haiku-judge scoring, golden-dataset curation builders |
| `@ice-nine/feedback-runtime` | Feedback-loop runtime machinery (archive observer, `eval-run` workflow factory, replay rendering, CF Access JWT verification, version-stamping script) — extracted out of agent-1 so agent apps cloned from it don't duplicate it; apps keep thin glue + fixtures |

### UI component policy

1. **Reuse `@ice-nine/design-system` first.** If a component already exists
   there, use it — don't reinvent it in an app.
2. **When the design system lacks a component, prefer shadcn/ui and AI
   Elements** (https://elements.ai-sdk.dev) as the source pattern — vendor and
   adapt rather than hand-rolling a novel design. Adapt to the host app's
   stack (e.g. web-app-1 is React 18 + Tailwind 3; evals-console is React 19 +
   Tailwind 4) — component APIs should mirror the upstream registry so a
   future move to the real registry is a drop-in.
3. **Promote generic components into `@ice-nine/design-system`.** If a new
   component is generic — or plausibly useful in more than one app (agent
   progress feeds, reasoning disclosures, status badges, ...) — add it to the
   design system and consume it from there, instead of leaving copies in app
   trees. Truly app-specific one-offs may live under the app (e.g.
   `apps/<app>/app/components/`).

## Key Commands

### Root level

```bash
pnpm install               # workspace install
pnpm dev                   # concurrently runs all 5 Workers (web-app-1 @ :3001 is the front door)
pnpm build                 # pnpm -r run build (incl. wrangler deploy --dry-run per app)
pnpm test                  # pnpm -r run test
pnpm test:ci               # same with JUnit reporter
pnpm type-check            # pnpm -r --parallel run type-check
pnpm lint                  # pnpm -r --parallel run lint
pnpm clean                 # remove all dist/build outputs
pnpm migrate               # prisma migrate deploy (uses $DATABASE_URL)
pnpm migrate:dev           # prisma migrate dev — creates a new migration locally
pnpm migrate:status        # show pending migrations
pnpm db:generate           # prisma generate
pnpm db:studio             # open Prisma Studio
pnpm infra:preview         # pulumi preview (filter to a stack with `--filter`)
pnpm infra:up              # pulumi up
pnpm infra:destroy         # pulumi destroy
```

### Local Postgres

```bash
./scripts/start-postgres.sh    # docker compose up -d postgres on :5432
./scripts/stop-postgres.sh     # docker compose stop postgres
docker compose -f docker-compose.dev.yml down -v   # wipe the volume
```

### `sdlc` CLI (`packages/dev-tools`)

```bash
node packages/dev-tools/bin/sdlc.js bootstrap --account-id <id> --zone <zone> [--gh-repo o/r] [--dry-run]
                                                                 # one-time new-project setup: mints project +
                                                                 # R2-state + Logpush tokens from CF_BOOTSTRAP_TOKEN,
                                                                 # creates the state bucket, writes dev-credentials.sh.
                                                                 # With --gh-repo it also creates+pushes the repo and
                                                                 # configures `main` branch protection (required checks;
                                                                 # needs GitHub Team/Pro for private repos or a public repo)
node packages/dev-tools/bin/sdlc.js preview <branch>             # DNS-safe slug (<=22 chars) — pure
node packages/dev-tools/bin/sdlc.js preview create --pr <N> [--slug <slug>]  # Neon branch + pulumi up + env-block gen + ordered deploys + agent secrets
node packages/dev-tools/bin/sdlc.js preview delete --pr <N> [--slug <slug>]  # reverse of create
node packages/dev-tools/bin/sdlc.js preview url --pr <N>         # print front-door URL
node packages/dev-tools/bin/sdlc.js preview refresh --pr <N>     # redeploy Workers only
node packages/dev-tools/bin/sdlc.js generate-wrangler-env --app <name> --slug <slug> --pulumi-outputs <json>
node packages/dev-tools/bin/sdlc.js detect-changes [base-ref]    # changed apps/packages relative to main
node packages/dev-tools/bin/sdlc.js neon create --pr <N>
node packages/dev-tools/bin/sdlc.js neon delete --pr <N>
node packages/dev-tools/bin/sdlc.js neon url --env <env>
node packages/dev-tools/bin/sdlc.js env scaffold                 # writes .env.local.example
node packages/dev-tools/bin/sdlc.js fetch-claude-tickets <N>     # Linear GraphQL, used by implement-tickets.yml
node packages/dev-tools/bin/sdlc.js evals seed --fixtures <dir>  # upsert golden Dataset/DatasetItem rows from
                                                                  # apps/agent-1/eval-fixtures/*.json; needs DATABASE_URL
```

### Per-app

```bash
pnpm --filter @ice-nine/web-app-1 dev       # wrangler dev :3001
pnpm --filter @ice-nine/api-app-1 dev       # wrangler dev :8000
pnpm --filter @ice-nine/worker-app-1 dev    # wrangler dev :8789
pnpm --filter @ice-nine/scheduler dev       # wrangler dev :8790
pnpm --filter @ice-nine/agent-1 dev         # flue dev --target cloudflare :8791

pnpm --filter @ice-nine/<app> type-check
pnpm --filter @ice-nine/<app> test
pnpm --filter @ice-nine/<app> build         # wrangler deploy --dry-run --outdir dist
pnpm --filter @ice-nine/<app> run deploy    # NOTE: `run deploy` — bare `pnpm deploy` is a reserved pnpm command
pnpm --filter @ice-nine/<app> tail --env <env>

# agent-1 AND web-app-1 resolve their env at BUILD time via CLOUDFLARE_ENV
# (flue / the Cloudflare Vite plugin emit a single-env config + a
# .wrangler/deploy redirect; `wrangler deploy --env X` is IGNORED for them):
CLOUDFLARE_ENV=staging pnpm --filter @ice-nine/agent-1 run deploy
```

### Per-package

```bash
pnpm --filter @ice-nine/database migrate:deploy     # CI / prod path
pnpm --filter @ice-nine/database migrate:dev        # local migration authoring
pnpm --filter @ice-nine/database neon:branch:create -- --pr <N>
pnpm --filter @ice-nine/design-system storybook     # :6006
pnpm --filter @ice-nine/system-tests test           # gated on APP_URL
```

## Local Dev Story

`pnpm dev` runs `concurrently` over all 5 Workers using `wrangler dev` per app:

| Worker       | HTTP port | Inspector port |
| ------------ | --------- | -------------- |
| web-app-1    | 3001      | 9230           |
| api-app-1    | 8000      | 9231           |
| worker-app-1 | 8789      | 9232           |
| scheduler    | 8790      | 9233           |
| agent-1      | 8791      | 9234           |

Always access through **web-app-1 on <http://localhost:3001>** — the single front door — to mirror production routing; service bindings resolve in-process between the Workers. Protected routes (e.g. `/chat`, `/auth-test`) 401 locally because no CF Access cookie is set; the public home `/` and `/api-ping` still render. For backend work hit api-app-1 directly on `:8000`.

`apps/*/wrangler.jsonc` declares `hyperdrive[].localConnectionString` pointing at the docker-compose Postgres (`postgresql://postgres:postgres@localhost:5432/ice_nine_dev`). When `wrangler dev` resolves `env.HYPERDRIVE.connectionString` it uses this string instead of the real Hyperdrive ID. Run `./scripts/start-postgres.sh` first or worker-app-1 will fail to start (other 4 Workers come up fine without it).

Queues, R2, KV are simulated by miniflare in-process: producer `.send()` → consumer `queue()` callback; R2 is ephemeral unless persistence is opted in via `.wrangler/state/`.

## CF Access auth flow

One CF Access app fronts the single front-door hostname (web-app-1). There is
NO group routing — the Access policy admits any user who logs in via the
client's Descope IdP, so the CF Access JWT carries no `custom.groups` claim.

```
Browser ─► CF edge (Access intercepts the front-door hostname)
            │
            ├─ Cookie present + valid AUD ───────────────► request reaches web-app-1
            │
            └─ Missing / expired
               302 to <team>.cloudflareaccess.com/cdn-cgi/access/login/<app>
                  │
                  └─ autoRedirectToIdentity: true
                     302 to api.descope.com/oauth2/v1/authorize?... (PKCE, openid email profile)
                        │
                        └─ Descope auths user (DS/DSR session or magic link/OTP)
                           302 back to <team>.cloudflareaccess.com/cdn-cgi/access/callback?code=...
                              │
                              └─ CF Access exchanges code with Descope, validates Descope ID token via Descope JWKS
                                 Mints CF Access JWT (iss=<team>.cloudflareaccess.com, aud=<app-aud>)  ← no groups
                                 Sets CF_Authorization cookie scoped to *.<apex>
                                 302 to originally requested URL
                                    │
                                    └─ Now reaches web-app-1.
                                       Loaders verify the JWT with jose.jwtVerify against
                                       <team>.cloudflareaccess.com/cdn-cgi/access/certs (requireAccess).
                                       For /agent/* + /api calls, the JWT is forwarded to the internal Workers.
```

Files:
- `apps/web-app-1/workers/app.ts` — front-door entry: `/agent`+`/workflows` proxy to agent-1, `/logout`, else React Router.
- `apps/web-app-1/workers/routing.ts` — pure proxy-path helpers + signout response.
- `apps/web-app-1/app/lib/auth.server.ts` — `requireAccess()` / `getIdentity()` (jose `jwtVerify`) for protected loaders. No group helpers.
- `apps/web-app-1/app/lib/api.server.ts` — `apiFetch()` BFF helper that forwards the CF Access JWT to api-app-1.
- `apps/api-app-1/src/middleware/auth.ts` — same `jose`-backed middleware; verifies the forwarded JWT.
- `infra/src/global/index.ts` — Descope IdP (no Access Groups).
- `infra/lib/workers/access.ts` — `createSelfHostedApp(...)`; omit `allowedGroupIds` → admit any IdP-authenticated user.

web-app-1 (the front door) has no inbound service binding — the only way to reach it is the public, CF-Access-fronted hostname — so it relies on the edge Access check and verifies the JWT in its loaders (`requireAccess`). The internal Workers it fans out to (api-app-1 verifies the forwarded JWT; agent-1 trusts its only callers) self-defend. Don't expose api-app-1 or agent-1 on a public hostname without adding their own Access app.

## Hyperdrive + Neon flow

**Project ownership — two modes** (per environment stack, `infra/src/environment/index.ts`):
- **PROJECT mode (default)**: with `neonProjectId`/`neonParentBranchId` config UNSET, Pulumi creates and owns a per-env Neon project (`ice-nine-<env>`) via `createNeonProject` (`infra/lib/workers/neon.ts` — REST curl through `command.local.Command`, no bridged provider) and uses its default main branch directly. The resource is `protect: true`: `pulumi destroy` refuses to delete it (and all its data) until `pulumi state unprotect` is run deliberately. The preview stack inherits the project id from the env stack output `neonProjectIdOut`.
- **BRANCH mode**: with BOTH config values set, the stack branches off an existing, externally-owned project (the original behavior). Preview stacks can override via `ice-nine-preview:neonProjectId`.

**Workers (api-app-1, worker-app-1)**: Read `env.HYPERDRIVE.connectionString`, pass it to `new pg.Pool(...)`, wrap with `new PrismaPg(pool)`, instantiate `PrismaClient({ adapter })`. **Create the client PER REQUEST — do NOT hoist it to module scope.** Cloudflare's Hyperdrive docs are explicit ("create a new database client on every request; Hyperdrive's connection pooling already eliminates the connection startup overhead"): a module-scoped pool triggers "Cannot perform I/O on behalf of a different request" and serves stale sockets after Neon suspends (intermittent first-query failures — live-caught). Use the `withDb(env, fn)` pattern in `apps/api-app-1/src/db.ts` (per-request client, `connectionTimeoutMillis`, pool ended in `finally`, callers map failures to structured 503s).

**Migrations**: Always go DIRECT to Neon. Hyperdrive caches/pools at the edge and breaks the transactional DDL semantics `prisma migrate deploy` relies on. The `migrations.yml` workflow reads `pulumi stack output --show-secrets neonPooledUrl` (masked with `::add-mask::`), exports it as `DATABASE_URL`, and runs `prisma migrate deploy` from a Node 20 runner.

**Local dev**: `localConnectionString` in `wrangler.jsonc` short-circuits Hyperdrive. Migrations run via `pnpm migrate:dev` against `postgresql://postgres:postgres@localhost:5432/ice_nine_dev`.

**Schema changes**:

1. Edit `packages/database/prisma/schema.prisma`.
2. `pnpm migrate:dev --name <change>` (creates + applies the SQL locally).
3. `pnpm db:generate` (regenerates `generated/prisma-client`).
4. Commit `schema.prisma` AND `prisma/migrations/*`.

## Agent app (apps/agent-1)

A Flue-based chat agent + workflow Worker. Demonstrates Flue 0.9.x on Cloudflare.

- **Composition.** Flue 0.9.2 (`@flue/runtime`, `@flue/sdk`, `@flue/cli`, `@cloudflare/shell`, `@cloudflare/codemode`, `agents`) mounted via `flue()` at `/agent` inside a minimal Hono Worker (`apps/agent-1/src/app.ts` is now 9 lines: import Hono + flue, mount, default-export). The chat surface is defined by a `createAgent` factory in `src/agents/chat.ts`; the `periodic-summary` workflow exports `route` (Hono middleware HTTP gate) + `run({ id, payload, env, init, log })` from `src/workflows/periodic-summary.ts`. **Build pipeline:** `flue build --target cloudflare` (run via the package's `build`/`deploy` scripts) scans `src/agents/` + `src/workflows/`, generates a Vite-bundled `.flue-vite/_entry.ts` containing per-name DO classes (`Chat` for agent name `chat`, `PeriodicSummaryWorkflow` for workflow name `periodic-summary`), wires up Flue's `routeAgentRequest` / `handleAgentRequest` / `handleWorkflowRequest` / WebSocket hibernation / fiber-backed workflow admission, and emits `dist/ice_nine_agent_1/{index.js,wrangler.json}` ready for `wrangler deploy --cwd dist/ice_nine_agent_1`. The user-authored `wrangler.jsonc` is the SOURCE config Flue reads; it declares `FLUE_REGISTRY` + `LOADER` + the resource bindings + the migration tags. Flue auto-merges `Chat` and `FLUE_WORKFLOW_PERIODIC_SUMMARY` DO bindings into the emitted `wrangler.json`. Migration v2's `new_sqlite_classes` must match those auto-generated class names exactly (`['FlueRegistry', 'Chat', 'PeriodicSummaryWorkflow']`).
- **LLM provider.** Anthropic only this iteration. Model string is `anthropic/claude-sonnet-4-5` (Flue parses the provider prefix). Secret: `ANTHROPIC_API_KEY` (required) — set with the value PIPED on stdin (`pbpaste | tr -d '\r\n' | wrangler secret put ANTHROPIC_API_KEY --name <worker>`); non-interactive prompts read empty stdin and silently upload an EMPTY secret. CI/preview deploys provision it automatically (`APP_SECRETS` in `packages/dev-tools/src/lib/wrangler.ts`, empty values skipped). The previous `AGENT_PROVIDER` / `AGENT_MODEL` env-var toggle and `OPENAI_API_KEY` secret are gone.
- **Sandbox.** Wired via the project-owned connector at `apps/agent-1/src/connectors/cloudflare-shell.ts` — generated by `flue add @cloudflare/shell`. Wraps `@cloudflare/shell`'s `Workspace` (DO-SQLite-backed durable filesystem) and `@cloudflare/codemode`'s `DynamicWorkerExecutor` (per-call isolated Worker spawned through `env.LOADER`) into Flue's `SandboxFactory`. Exposes a single `code` tool: the LLM emits an `async () => { ... }` snippet that runs against a `state.*` workspace API (read/write/stat/readdir/mkdir/rm + planEdits + replaceInFiles). External `fetch`/`connect` are disabled by default; there is no `bash` — use `@cloudflare/sandbox` Containers if Linux commands are needed. Both `src/agents/chat.ts` and `src/workflows/periodic-summary.ts` build the sandbox the same way: `getDefaultWorkspace()` (reads DO storage via `@flue/runtime/cloudflare`'s `getCloudflareContext`) + `getShellSandbox({ workspace, loader: env.LOADER })`. The connector also exports `hydrateFromBucket(workspace, env.BUCKET)` (returns the seeded-file count) — `periodic-summary` calls it before its agent runs, copying every object under the bucket's `workspace-seed/` prefix into the workspace (`workspace-seed/notes/a.md` → `/notes/a.md`). Gotcha: `wrangler r2 object put` writes to LOCAL simulated R2 by default — pass `--remote` to seed the real bucket (verified the hard way in e2e).
- **Tool palette.** Built from `@ice-nine/agent-tools`:
  - Always-on `basicTools(workspace)` — `Read`, `Write`, `Edit`, `Glob`, `Grep`, `LS`, `TodoWrite` (all map to `state.*` on the workspace).
  - Always-on for the chat agent — `WebFetch` (Haiku extraction via `ANTHROPIC_API_KEY`), `AskUserQuestion` (fire-and-end-turn; rendered as structured UI by web-app-1's `/chat` route).
  - Opt-in for the chat agent when `BRAVE_SEARCH_API_KEY` is set — `WebSearch` (Brave). Forkers wanting Tavily/Exa copy `packages/agent-tools/src/tools/web-search.ts`.
  - Workflows (`periodic-summary`) get the same `basicTools` + `WebFetch`, no `AskUserQuestion` or `WebSearch`.
  - The codemode `code` tool from the sandbox connector stays alongside — explicit tools are fast paths, `code` is the orchestration vehicle for multi-step composition. The LLM picks.
- **Skills.** None by default. `apps/agent-1/src/skills/README.md` is a fork-hint. The tool palette is self-documenting via schemas; add domain-specific `SKILL.md` files only when you have real procedural concerns to encode.
- **Persona.** `apps/agent-1/src/agents/AGENTS.md` — Flue's `composeSystemPrompt` concatenates it verbatim into the chat agent's prompt.
- **Routing through web-app-1 (front door).** Two branches in `apps/web-app-1/workers/app.ts` (see `workers/routing.ts`), gated only by the front-door CF Access app (no group check):
  - `/agent` and `/agent/*` → service binding `AGENT_1`, path passed through unchanged (WebSocket upgrade preserved for `/agent/agents/<name>/<id>`).
  - `/workflows` and `/workflows/*` → service binding `AGENT_1`, rewritten to `/agent/workflows/...` so the request lands on Flue's workflow router. HTTP only (no WS).
  - The previous `/api/mcp/agent-1/*` route is gone (no `AgentOneMcp` / `McpAgent` DO this iteration).
- **Bindings.** `LOADER` (Worker Loader) drives the codemode sandbox (per-call isolated Worker spawn). DO bindings: `FLUE_REGISTRY` (declared in our `wrangler.jsonc`), `Chat` + `FLUE_WORKFLOW_PERIODIC_SUMMARY` (auto-added by Flue's CLI). Migration `v2` deletes the old `AgentOne` + `AgentOneMcp` SQLite classes and adds `FlueRegistry` + `Chat` + `PeriodicSummaryWorkflow`. `HYPERDRIVE`, `BUCKET`, `KV`, `MAIN_QUEUE` are preserved but idle — kept for future workflows so wiring doesn't have to be redone. `BUCKET` is also reachable from workflows via the connector's `hydrateFromBucket` helper.
- **What user code CAN'T hook into (yet).** As of Flue 0.9.2 the public API does NOT expose `extend({ base })` / `onStart` / `scheduleEvery` / `runFiber` / `stash` / `onFiberRecovered` to user code, so we can't add per-agent background work (e.g. periodic memory compaction) without bypassing Flue's generated entry. Workflow runs are fiber-TRACKED via Flue's internal `StartWorkflowAdmissionFn`: verified on real Cloudflare, a run interrupted by DO eviction (e.g. mid-run redeploy) is durably marked `errored` ("Flue workflow execution was interrupted…") on the next activation — it is NOT auto-resumed; the caller re-triggers if appropriate.
- **Run inspection.** `admin()` from `@flue/runtime/routing` is mounted at `/agent/admin` (`GET /agent/admin/agents`, `/agent/admin/runs`, `/agent/admin/runs/:runId`) — read-only deployment inspection, gated by CF Access at the front door (web-app-1) like the rest of `/agent/*`.
- **Workflow URL surfaces.** Inside agent-1: `POST /agent/workflows/periodic-summary` (Flue's router). Public alias via web-app-1's proxy: `POST /workflows/periodic-summary`. The workflow accepts `{ trigger: 'http' | 'cron', payload?: Record<string, unknown> }`. Invocation is **async**: the POST returns `202 { status: 'accepted', runId }` and the fiber-backed run continues durably in the workflow DO. Inspect with `GET /agent/runs/<runId>` (URL-encode the runId) — the completed record's `result` field carries the workflow's `{ result, runDurationMs, trigger }` return value. Also available: `/agent/runs/<runId>/events` and `/agent/runs/<runId>/stream`.

### Order-extraction example — the realistic-agent pattern map

The `order-extraction` workflow + `/review` gate is the template's deep
end-to-end example (fictional print shop; email + PDF RFQ → structured,
cited, validated proposal → human approval → corrections as labeled data).
Full walkthrough: `apps/agent-1/README.md` "Anatomy of a realistic agent".
The patterns it demonstrates:

| Pattern | Where |
| --- | --- |
| World-state loaded at session start (never mid-loop) | `src/workflows/order-extraction.ts` seed pre-step |
| Deterministic document parsing as infra, not agent work | `src/lib/pdf-extract.ts` (`unpdf`) pre-step |
| Structured output as the contract (Flue typed results) | `src/lib/extraction-schema.ts` (valibot) |
| Confidence + citation on every claim; explicit `inferred` | `ExtractionField` shape + prompt rules |
| Gap detection with "why we need this to quote" reasons | `gaps` + workflow-computed `gapKeys` |
| Deterministic-rules/LLM-judgment split | `src/lib/catalog-validator.ts` — workflow code fills `warnings` |
| Review card: agents draft, humans decide | `ExtractionReview` model + api-app-1 `/reviews` + web-app-1 `/review` |
| Corrections become labeled data as a side effect | resolve → `buildAnnotation` `Score` (feedback-loop path) → promote → replay |
| Ask-don't-guess deferral in chat | `src/agents/AGENTS.md` persona + `AskUserQuestion` |
| Replay-safe + eval-ready by construction | existence-gated pre-steps; eval glue strips `HYPERDRIVE`; golden fixtures in `eval-fixtures/` |

See `apps/agent-1/README.md` for the per-skill / per-workflow walkthroughs.

## Feedback loop

Turns the chat agent + workflows into a self-improving loop: capture every real turn, curate datasets from it, replay them against the current agent config, score, and surface results locally.

- **Archive observer.** The machinery lives in `@ice-nine/feedback-runtime`'s `registerArchiveObserver` (`packages/feedback-runtime/src/archive.ts`) — registers a SECOND `observe()` subscriber alongside the GenAI tracer in `apps/agent-1/src/observability.ts` (same event-stream idiom). It pairs each `turn_request`/`turn_end` into ONE `AgentTrace` row (+ `AgentSession` upsert) written via `HYPERDRIVE` (`@ice-nine/database`, `pairTurnEvents` from `@ice-nine/feedback`). Writes are fire-and-forget — never blocks or fails a turn, errors just get logged. No-op unless `env.ARCHIVE_ENABLED === 'true'` (kill-switch) and `HYPERDRIVE` is bound. Skips compaction turns and anything inside an `eval-run` workflow run, so the eval harness never archives its own replays. `apps/agent-1/src/archive.ts` is now thin glue: it imports its own `agent-versions.json` and calls `registerArchiveObserver({ versions })`.
- **Build-time version stamping.** `packages/feedback-runtime/bin/stamp-agent-versions.mjs` (invoked per-app as `node ../../packages/feedback-runtime/bin/stamp-agent-versions.mjs --app-root .`, the `stamp` prefix of `dev`/`build`/`deploy` in `apps/agent-1/package.json`) hashes each agent/workflow source file + shared prompt sources (`src/agents/AGENTS.md` by default, override with `--shared`) into `<app-root>/src/generated/agent-versions.json` (committed) — fills in the `promptVersion()` stub exported from `apps/agent-1/src/observability.ts`, used by both the archive rows and the GenAI spans to say exactly which prompt+config produced a turn.
- **Prisma models.** `AgentSession` / `AgentTrace` / `Score` / `Dataset` / `DatasetItem` / `EvalRun` / `EvalResult` (`packages/database/prisma/schema.prisma`). Gotcha: `AgentTrace.index` is an in-memory per-session counter that resets on isolate eviction — consumers must order a session's turns by `createdAt`, not `index`.
- **Datasets.** Two `CaseTier`s: `production` (promoted from the archive via the evals-console UI) and `golden` (seeded from fixture files under `apps/agent-1/eval-fixtures/` via `node packages/dev-tools/bin/sdlc.js evals seed --fixtures apps/agent-1/eval-fixtures`, `DATABASE_URL` set).
- **`eval-run` workflow — FULL AGENTIC REPLAY.** The engine is `createEvalRunWorkflow({ versions, chatAgent, workflows })` in `@ice-nine/feedback-runtime` (`packages/feedback-runtime/src/eval-run.ts`); `apps/agent-1/src/workflows/eval-run.ts` is thin glue registering the app's REAL agents: `chatAgent: { build: buildChatAgentConfig }` (extracted from `src/agents/chat.ts` — same model/tools/sandbox as production) and `workflows: { 'periodic-summary': { run, buildSandbox } }`. Served at `POST /agent/workflows/eval-run`, body `{ trigger: 'cron' | 'pr' | 'manual' }`. A `DatasetItem` is an **episode** (`EpisodeInput` union in `@ice-nine/feedback`, `kind: 'chat' | 'workflow'`, v2): the frozen *starting state* (chat: conversation history + trigger message + workspace seed; workflow: trigger payload + workspace seed). Replay reruns the ENTIRE live agentic loop from that state with real tools: chat history is preloaded via a per-item in-memory Flue `SessionStore` (verbatim archived `AgentMessage` envelopes, reassembled by prompt-group segmentation in `packages/feedback/src/reassemble.ts`, thinking blocks stripped from history), then the trigger is delivered with `session.prompt(text, { model, signal })`; workflow episodes run the app's real `run()` under a wrapped `FlueContext` (BUCKET stripped, per-item harness names, sandbox from `buildSandbox`). Each item gets an isolated namespaced `Workspace` seeded from `workspaceSeed` (torn down after) and an optional transaction-rollback DB handle (`needsDb` registration flag, off by default). Scores the FINAL output only: `exactMatch` (canonicalized JSON for structured outputs) or the pinned-Haiku judge via Flue **typed results** (valibot `JudgeSchema` — no response parsing). `PASS_THRESHOLD = 0.7`; budgets: `EVAL_MAX_CASES` (50), `EVAL_TOKEN_BUDGET` (500000, checked between episodes), `EVAL_EPISODE_TIMEOUT_MS` (180000, per-episode abort). Per-item errors are isolated — a failed replay records a zero-score `EvalResult` and the batch continues. Capture side: the archive observer also snapshots the chat workspace per turn (hash-gated, capped, `WorkspaceSnapshot` rows) and records workflow `run_start` payloads onto `AgentSession.payload` — that's what promote freezes into episodes. Replayed workflows keep live bindings (`MAIN_QUEUE`, `KV`, …) except `BUCKET` — keep replayable workflows free of side-effecting bindings, or strip them via the wrapped context when registering.
- **Triggers.** Manual/front-door only for now: `POST /workflows/eval-run` through web-app-1 (or `/agent/workflows/eval-run` on the binding). No scheduled cron — deliberately removed until it's needed; when adding one back, follow "Cron-triggered workflows" below AND admit the cron relay in the workflow's `route` gate the way `periodic-summary` does: `verifyInternalToken(c.req.raw, env.INTERNAL_TRIGGER_TOKEN)` before falling back to `verifyAccess` (the queue path carries no CF Access JWT).
- **evals-console.** `apps/evals-console` — local-only, never deployed (no wrangler config). Hono JSON API (`src/server.ts`, `@hono/node-server`, loopback-bound `127.0.0.1:4400` — it serves unauthenticated conversation data + write endpoints) + a Vite React SPA (`src/ui`, `:4401`, proxying `/api`). Connects directly via `DATABASE_URL` (no Hyperdrive). Run with `DATABASE_URL=<db> pnpm --filter @ice-nine/evals-console dev`. Shows per-agent eval dials, run detail (worst-first, expected vs actual, judge notes), and session/archive browsing with per-turn Approve/Reject/Edit + promote-to-`Dataset`. UI stack (console-only, rest of the monorepo unchanged): React 19 + Tailwind 4 + shadcn/ui + AI Elements (vendored under `src/ui/components/ai-elements/` from the elements.ai-sdk.dev registry; the transcript view renders archived envelopes as chat bubbles/tool collapsibles). It does NOT use `@ice-nine/design-system`.

## Queue + Cron patterns

### Adding a queue job

1. Create `apps/worker-app-1/src/jobs/my-job.ts`:

   ```ts
   import { z } from 'zod';
   import { defineJob } from '../define-job';

   export const myJob = defineJob({
     type: 'my-job',
     schema: z.object({ id: z.string() }),
     handler: async ({ payload, env, ctx }) => {
       // env.HYPERDRIVE, env.BUCKET, env.KV, env.MAIN_QUEUE are all available.
     },
   });
   export default myJob;
   ```

2. Register in `apps/worker-app-1/src/jobs/index.ts` (`jobs` array + `jobByType` Map).

3. Enqueue from any producer (api-app-1, scheduler, or worker-app-1 itself):

   ```ts
   await env.MAIN_QUEUE.send({ type: 'my-job', payload: { id: '...' } });
   ```

Constraints:
- **15-minute wall** per batch invocation. Jobs needing more must split into continuation messages.
- **128 KB max message size** (vs SQS 256 KB). Large payloads → upload to R2, send only the key.
- **Retry semantics**: handler throws → `msg.retry({ delaySeconds: Math.min(900, 30 * 2 ** msg.attempts) })`. Exhausted after `max_retries: 3` → DLQ.
- **Zod validation failures are acked immediately** (poison; retry won't help).

### Adding a cron

1. Add the cron entry to the env block in `apps/scheduler/wrangler.jsonc` `env.<env>.triggers.crons`.
2. Add a handler in `apps/scheduler/src/cron-jobs/<name>.ts` exporting `{ name, schedule, handler }`.
3. Register in `apps/scheduler/src/cron-jobs/index.ts`.

In `scheduled(controller, env, ctx)` the handler looks up by `controller.cron`, then enqueues onto `env.MAIN_QUEUE`. Preview envs leave `triggers.crons: []` and set `BYPASS_CRONS=true`; the handler short-circuits on either.

### Cron-triggered workflows (scheduler → worker-app-1 → agent-1)

The agent-1 `periodic-summary` workflow is driven on a daily cron via a three-Worker chain that re-uses the existing queue plumbing instead of letting the scheduler call into agent-1 directly:

```
apps/scheduler        cron `0 9 * * *`   (apps/scheduler/src/cron-jobs/agent-workflow-tick.ts)
   │
   │ env.MAIN_QUEUE.send({
   │   type: 'agent-workflow-tick',
   │   payload: { workflow: 'periodic-summary',
   │              input: { trigger: 'cron', payload: {} },
   │              scheduledAt, cron }
   │ })
   ▼
apps/worker-app-1     defineJob `agent-workflow-tick` (apps/worker-app-1/src/jobs/agent-workflow-tick.ts)
   │
   │ env.AGENT_1.fetch(
   │   'http://localhost/agent/workflows/periodic-summary',
   │   { method: 'POST', body: JSON.stringify(input) }
   │ )
   ▼
apps/agent-1          flue() mounted at /agent
   │
   │ Flue routes to /agent/workflows/periodic-summary → durable admission
   ▼
returns 202 { status: 'accepted', runId } — the fiber-backed run finishes
independently inside the workflow DO; poll GET /agent/runs/<runId> if the
result is needed. The queue job ends at admission (not bounded by the
15-min consumer wall).
```

**Auth on the cron path.** The relay has no user, so no CF Access JWT. worker-app-1 sends the shared secret `INTERNAL_TRIGGER_TOKEN` in an `x-internal-token` header; the workflow's `route` gate accepts it via `verifyInternalToken` (`@ice-nine/feedback-runtime`) before falling back to `verifyAccess`, and web-app-1 strips that header from every public request it proxies (`stripInternalHeaders` in `workers/routing.ts`). Set the same value on both Workers (one GitHub secret, `INTERNAL_TRIGGER_TOKEN`; `sdlc deploy` uploads it). With it unset, worker-app-1 acks the tick with a warning instead of retrying a guaranteed 401 into the DLQ.

worker-app-1 needs an `AGENT_1` service binding in its `wrangler.jsonc`. The hostname in the fetch URL is irrelevant in production — service bindings ignore the host — but keep it `localhost`: agent-1's local dev server (`flue dev`, Vite) 403s any other Host — but the `/agent/...` path prefix matters because that's where `flue()` is mounted inside agent-1.

To add a new cron-triggered workflow:

1. Add a workflow module to `apps/agent-1/src/workflows/<name>.ts` exporting `route` + `run` (Flue auto-discovers it).
2. Add a cron handler to `apps/scheduler/src/cron-jobs/<name>.ts` that enqueues `{ type: 'agent-workflow-tick', payload: { workflow: '<name>', input: {...} } }` (or a new job type if the payload shape differs).
3. The existing `agent-workflow-tick` job in worker-app-1 dispatches by `workflow` name, so no change there unless the payload shape needs to widen.

## Long-running async processing (Cloudflare Workflows)

Wall-time limits: HTTP requests are unlimited (while the client stays connected); **cron triggers, queue consumers, and DO alarms are hard-capped at 15 minutes**; **Workflow steps have unlimited wall time** (I/O-bound waits explicitly supported), durable per-step retries with backoff, and instances survive evictions/redeploys — completed steps never re-run.

**Queue consumers are triggers, Workflows do long work.** Any job fronting work that can exceed (or even approach) 15 minutes must be a one-line shim that calls `env.MY_WORKFLOW.create({ params })` and ends — never do the work in the consumer (live-caught downstream: a long transcription walled at exactly 900s, was silently redelivered, and looped toward the DLQ).

Runnable example: `apps/worker-app-1/src/workflows/sample-pipeline.ts` (`SamplePipeline`, triggered by the `sample-pipeline` queue job) — a KV-backed miniature embodying the hard-won correctness rules (checkpoint/IO step split, state-aware idempotency, conditional advances with lost-race stops, skip short-circuits, durable failure marking, small serializable step returns). Full rules + decision guide (Workflows vs Queues vs DO vs Containers): [docs/workflows.md](./docs/workflows.md). Note: these are Cloudflare Workflows (infra pipelines); Flue workflows on agent-1 are a different, agent-level concept.

To add a workflow to an app:

1. Create `src/workflows/<name>.ts` — a `WorkflowEntrypoint<Env, Params>` subclass composing `step.do(...)` calls (crib from `sample-pipeline.ts`).
2. Export the class from the Worker entry (`src/index.ts`) and add `MY_WORKFLOW: Workflow` to `src/env.ts`.
3. wrangler.jsonc: add `workflows: [{ binding, name, class_name }]` top-level, in **each** `env.<name>` block (per-env `name` — envs do NOT inherit), and in the `__preview_template` block with `<name>-{{SLUG}}`.
4. Trigger via a one-line queue-job shim (or `MY_WORKFLOW.create(...)` from an HTTP handler); test the orchestration with a stubbed `WorkflowEntrypoint` + run-immediately `step.do` (see `apps/worker-app-1/tests/sample-pipeline.test.ts`).

## Preview environment lifecycle

Driven by `sdlc preview create/delete` and the `pull_request.yml` workflow.

- **Open / sync**: `pull_request.yml` → `sanitize-branch-name` (`sdlc preview <branch>`) → `spawn-preview` runs `sdlc preview create --pr <N> --slug <slug>`, which does everything: Neon branch (REST) → `pulumi up organization/ice-nine-preview/<slug>` (config set from CI env vars) → `generate-wrangler-env` per app → **dependency-ordered** deploys (api, agent, worker, scheduler, web — service bindings must reference existing Workers) → agent-1 secrets provisioned from CI env → sticky PR comment with the front-door URL. web-app-1 is built with `CLOUDFLARE_ENV=<slug>` (the Vite plugin resolves the env at BUILD time; `wrangler deploy --env` is ignored for it).
- **Close**: `cleanup-preview` → `sdlc preview delete --pr <N> --slug <slug>`: `wrangler delete` per app (reverse order) → `pulumi destroy` + `stack rm` → Neon branch delete (REST).
- **Nightly orphan sweep**: `cleanup-previews.yml` cross-references `pulumi stack ls --json` with `gh pr list --state open`, destroys stacks older than `GRACE_PERIOD`.

Each PR gets its own Hyperdrive config, R2 bucket, KV namespace, queue + DLQ, and one CF Access Application (on the per-PR front-door host → web-app-1). Preview shares the global Descope IdP; admission is any IdP-authenticated user (no groups).

## wrangler.jsonc + `__preview_template` pattern

Wrangler does NOT inherit between envs. Every per-env override (including the per-PR slug) must be a full `env.<name>` block.

Each `apps/*/wrangler.jsonc` has a hand-maintained template inside a marker comment block:

```jsonc
{
  "name": "ice-nine-api-app-1",
  "env": {
    "dev":     { "name": "...", "vars": { ... }, "hyperdrive": [{ "id": "..." }], ... },
    "staging": { ... },
    "prod":    { ... }
  }
  // __preview_template:start
  // {
  //   "name": "ice-nine-api-app-1-{{SLUG}}",
  //   "vars": { "INFR_ENV": "preview-{{SLUG}}", "CF_ACCESS_AUD": "{{API_AUD}}" },
  //   "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "{{HYPERDRIVE_ID}}" }],
  //   "r2_buckets": [{ "binding": "BUCKET", "bucket_name": "{{R2_BUCKET}}" }],
  //   "kv_namespaces": [{ "binding": "KV", "id": "{{KV_NAMESPACE_ID}}" }],
  //   "queues": { "producers": [{ "binding": "MAIN_QUEUE", "queue": "{{QUEUE_NAME}}" }] }
  // }
  // __preview_template:end
}
```

At CI deploy time:

1. `sdlc generate-wrangler-env --app <name> --slug <slug> --pulumi-outputs <json>` reads the template.
2. Substitutes `{{SLUG}}`, `{{HYPERDRIVE_ID}}`, `{{R2_BUCKET}}`, `{{KV_NAMESPACE_ID}}`, `{{QUEUE_NAME}}`, `{{API_AUD}}`, ... from Pulumi's `stack output -j`.
3. Writes the resulting JSON into a real `env.<slug>` block on the JSONC file.
4. `wrangler deploy --env <slug>` consumes the merged file.

The merge is ephemeral — CI working dir only, not committed.

**Do not delete or reorder the start/end markers.** The regex in `packages/dev-tools/src/commands/generate-wrangler-env.ts` requires them exactly.

## Pulumi stack architecture

State backend: R2 via S3-compatible API. The `pulumi-login` composite action sets `AWS_*` env vars to an R2 token and runs `pulumi login s3://...?endpoint=...&s3ForcePathStyle=true`.

| Stack          | Path                  | Owns                                                                                          |
| -------------- | --------------------- | --------------------------------------------------------------------------------------------- |
| `global`       | `infra/src/global`    | Descope project + OIDC client secret (MANAGED mode via official `@descope/pulumi-descope` provider + access-key dynamic resource; MANUAL mode via `descopeClientId`/`descopeClientSecret` config), CF Access OIDC IdP, zone reference (no Access Groups — group routing was removed) |
| `shared`       | `infra/src/shared`    | `ice-nine-shared-logs` R2 bucket, shared-config KV, a **Pulumi-minted account API token** scoped to that bucket (S3 creds derived: access-key-id = token id, secret = sha256 of token value), and the account-level `LogpushJob` shipping `workers_trace_events`. Requires the provider token to have `Account API Tokens: Edit` + `Logs: Edit`. Every Worker sets `logpush: true` to opt in |
| `environment`  | `infra/src/environment` (`Pulumi.dev.yaml` / `.staging.yaml` / `.prod.yaml`) | Per-env Neon project + main branch + Hyperdrive, R2 uploads bucket (+ CORS + lifecycle), KV cache, agent-1 R2+KV, work queue + DLQ, one CF Access Application + policy (front-door host). The front-door Custom Domain is NOT Pulumi-managed — web-app-1's wrangler.jsonc declares `routes: [{ pattern, custom_domain: true }]` and wrangler creates it at deploy time |
| `preview`      | `infra/src/preview`   | Per-PR Neon branch (forks from env.staging), Hyperdrive, R2 bucket, KV, queue + DLQ, one Access Application (front-door host); the per-PR Custom Domain is created by wrangler at deploy time via web-app-1's `__preview_template` routes |

Reusable factories live under `infra/lib/workers/`:
- `queues.ts` — `createQueuePair({ accountId, envName, baseName })` → `{ main, dlq, mainName, dlqName }` (consumers are wrangler-owned).
- `r2.ts` — `createR2Bucket({ accountId, name, bucketName, ... })`.
- `access.ts` — `createSelfHostedApp({ accountId, name, domain, identityProviderId, allowedGroupIds?, ... })`; omit `allowedGroupIds` → admit any IdP-authenticated user.
- `neon.ts` — `createNeonProject(...)` (PROJECT mode, `protect: true`) + `createNeonBranch(...)`; REST curl via `command.local.Command`, bash-pinned (dash rejects `pipefail`), role password parsed from `connection_uris`.
- `descope.ts` — `createDescopeProject(...)` + `DescopeAccessKey` dynamic resource (mints the OIDC client secret).

Pulumi never owns Worker code or `wrangler secret put` values — that's exclusively wrangler's job.

## Common development tasks

### Add a route to api-app-1

1. Create `apps/api-app-1/src/routes/my-route.ts` exporting a Hono sub-app.
2. Mount it in `apps/api-app-1/src/index.ts`: `app.route('/my-route', myRoute)`.
3. If the route needs auth: place after the `auth` middleware (it sets `c.var.user`); for public routes (like `/health`) place before.
4. Add a vitest in `apps/api-app-1/tests/` using `@cloudflare/vitest-pool-workers`.

### Add a queue job

See "Queue + Cron patterns" above.

### Add a cron

See "Queue + Cron patterns" above.

### Add an R2 bucket

1. Add a `cloudflare.R2Bucket` (+ optional CORS + lifecycle + custom domain) in `infra/src/environment/index.ts` and `infra/src/preview/index.ts`.
2. Export the bucket name from each stack's outputs.
3. Add the binding to the consuming Worker's `wrangler.jsonc`: top-level `r2_buckets: [{ binding: "NEW_BUCKET", bucket_name: "..." }]` + per-env override + a placeholder in the `__preview_template` block.
4. Add `NEW_BUCKET: R2Bucket` to the Worker's `Env` interface.

### Add an env var

- **Non-secret**: add to `vars: { ... }` in each `env.<name>` block of the consuming Worker's `wrangler.jsonc`. Add a placeholder to `__preview_template`. Add to the Worker's `Env` interface.
- **Secret**: do NOT add to `vars`. Add `NEW_SECRET` to the `secrets:` block of the relevant deploy job in `.github/workflows/` (and to `APP_SECRETS` in `packages/dev-tools/src/lib/wrangler.ts` if previews need it). Add the GitHub secret. Add to the `Env` interface as `string`. For local dev, add to `apps/<app>/.dev.vars` (gitignored). When setting manually, PIPE the value on stdin — non-interactive prompts silently upload an empty secret.

### Add a skill to agent-1

See `apps/agent-1/README.md` section "Adding a skill". TL;DR: create `apps/agent-1/src/skills/<slug>/SKILL.md` with YAML frontmatter (`name`, `description`) + markdown body. Flue auto-discovers it.

### Add a workflow to agent-1

See `apps/agent-1/README.md` section "Adding a workflow". TL;DR: create `apps/agent-1/src/workflows/<name>.ts` exporting `route` (Hono middleware HTTP gate) + `run(ctx)`. Flue auto-discovers it and serves `POST /agent/workflows/<name>`. For cron-triggered workflows also wire `apps/scheduler` + `apps/worker-app-1` per "Cron-triggered workflows" above.

### Add a Pulumi resource

1. Edit `infra/src/<stack>/index.ts` (or a sub-module under `infra/lib/workers/`).
2. `pnpm --filter @ice-nine/infra preview --stack <stack>` to inspect the diff.
3. `pnpm infra:up` (or push the change so CI applies it).
4. If the resource produces a value Workers need, export it (`export const x = ...`) and update `sdlc generate-wrangler-env` substitution map if applicable.

## Type-safe Workers env bindings

Each Worker has its own `worker-configuration.d.ts` generated by `wrangler types`, plus a hand-maintained `Env` interface in `src/env.ts`:

```ts
// apps/api-app-1/src/env.ts
export interface Env {
  // vars
  INFR_ENV: 'dev' | 'staging' | 'prod' | `preview-${string}`;
  CF_ACCESS_TEAM: string;
  CF_ACCESS_AUD: string;
  LOG_LEVEL: 'debug' | 'info' | 'warn' | 'error';

  // bindings
  HYPERDRIVE: Hyperdrive;
  BUCKET: R2Bucket;
  KV: KVNamespace;
  MAIN_QUEUE: Queue<{ type: string; payload: unknown }>;

  // secrets (string at runtime)
  DESCOPE_MANAGEMENT_KEY: string;
  R2_ACCESS_KEY_ID: string;
  R2_SECRET_ACCESS_KEY: string;
}
```

Hono types it via `new Hono<{ Bindings: Env; Variables: { user?: CFAccessIdentity } }>()`. RR v7 reaches `env` via `context.cloudflare.env` inside loaders. Queue handlers receive `env` as the second arg of `queue(batch, env, ctx)`. Cron handlers receive it as the second arg of `scheduled(controller, env, ctx)`.

Regenerate after editing `wrangler.jsonc` bindings:

```bash
pnpm --filter @ice-nine/<app> exec wrangler types
```

## Observability

- `wrangler tail` CANNOT capture logs from Durable Object hibernated-WebSocket handlers (e.g. Flue's chat message handling). For those, read the Logpush archive: account-level job → `ice-nine-shared-logs` R2 bucket, date-prefixed gzipped NDJSON, ~30s batches. Every Worker must keep `logpush: true` in its wrangler config to be captured.
- Per-worker dashboards: `observability.enabled: true` (Workers Logs).
- `@ice-nine/otel` (`packages/otel`) is a hand-rolled OTel core — no `@opentelemetry/*` runtime deps — that ships traces/logs/metrics from every Worker straight to Coralogix over OTLP/HTTP JSON, batched per-invocation and flushed via `ctx.waitUntil`. `resolveOtelConfig(env)` (`packages/otel/src/config.ts`) reads `CORALOGIX_SEND_DATA_KEY` (secret), `OTEL_SERVICE_NAME`, `CORALOGIX_DOMAIN` (default `eu2.coralogix.com`), `INFR_ENV`, `OTEL_TRACES_SAMPLE_RATE` (default `1`), and (agent-1 only) `OTEL_GENAI_CAPTURE_CONTENT`. **No-op rule**: missing `CORALOGIX_SEND_DATA_KEY` or `OTEL_SERVICE_NAME` ⇒ `enabled: false` ⇒ every wrapper (`instrumentFetch`/`instrumentQueue`/`instrumentScheduled`, `withSpan`, `emitLog`, `emitGauge`) is a true no-op — local dev and unconfigured forks pay zero cost. Instrumented per app: web-app-1 wraps its `fetch` export and injects `traceparent` into `apiFetch()` + the `/agent`/`/workflows` proxy; api-app-1 has an OTel Hono middleware (route/status attrs + `errorHandler` calling `recordException`) and stamps `queueMeta()` onto every `MAIN_QUEUE.send()` envelope from `/workflow/dispatch`; worker-app-1 opens a per-message CONSUMER span (`withQueueMessageSpan`) parented on the producer's trace via the envelope's `meta.traceparent`, with a `ice_nine.job.outcome` attr (`ok`/`retry`/`dlq-bound`); scheduler wraps `scheduled()`, emits a `cron.heartbeat` gauge every tick, and its `metrics-tick` cron reads `MAIN_QUEUE`/`MAIN_QUEUE_DLQ` `.metrics()` into `queue.backlog.*` gauges; agent-1 has a Hono middleware root span plus a Flue `observe()` subscriber (`src/observability.ts`) mapping `turn`/`tool_call` events onto GenAI-semconv spans (`chat <model>`, `execute_tool <name>`, `gen_ai.*` attrs incl. token usage/cost), content capture gated behind `OTEL_GENAI_CAPTURE_CONTENT`. The queue envelope carries an optional `meta: { traceparent?, tracestate?, enqueuedAt? }` so a dispatch → queue → consumer hop shares one trace id even across retries. Full architecture, config reference, Coralogix bootstrap/rotation runbook, and live verification steps (including the poison-job → DLQ → alert path): [docs/observability.md](./docs/observability.md).

## Cost monitoring

- `packages/cost` (@ice-nine/cost) + the scheduler's daily `cost-collect` cron (`30 5 * * *`) emit cost gauges to Coralogix over `@ice-nine/otel`: `cost.provider.usd` / `cost.provider.usage` (Cloudflare usage × published rates — approximate) and `cost.ai.usd` (per-item unit economics). **Every cost metric carries `solution` + `env` attributes.** AI provider cost APIs are deliberately NOT collected: shared keys can't attribute per solution (and Anthropic's Admin API needs a team org) — AI spend comes from `emitItemCost` + the `gen_ai.usage.cost_total` attr already on GenAI turn spans; reintroduce provider reconciliation only once per-solution credentials exist.
- **One collector per solution, scoped by resource-name prefixes** — never account-wide (all solutions share one CF account; account-wide collectors double-count across repos).
- **When app code computes a per-item AI cost** (tokens × rates, provider cost figures), also call `emitItemCost({solution, env, itemId, usd, stage?, model?})` from `@ice-nine/cost` — that's what feeds the unit-economics dashboard.
- Cloudflare unit prices have NO API; constants live in `packages/cost/src/prices.ts` with source URLs, guarded by the `price-drift` CI job (fails when a published docs-page number changes — update the constant + `asOf`).
- Secrets (optional; cron no-ops without them; NOT provisioned to previews): `CF_ANALYTICS_TOKEN` on the scheduler. Dashboards ARE Pulumi-managed — via the `CoralogixDashboard` dynamic resource (`infra/lib/workers/coralogix-dashboard.ts`; the bridged `coralogix.Dashboard` is unusable with `content_json` — `ConflictsWith(name)` vs Pulumi auto-naming). The cost dashboard is **per-project** (`Cloud costs — ice-nine`, every query filtered to `solution="ice-nine"`), owned by this project's shared stack; downstream solutions create their own via parity port (rename + swap the `solution` selector), and cross-project comparison happens ad hoc in the metrics explorer. Edit the committed JSON → `pulumi up`. Full guide: [docs/cost-monitoring.md](./docs/cost-monitoring.md).

## Reference

- Full system architecture with diagrams (topology, auth, data plane, async, agent platform, observability, IaC, CI/CD): [docs/architecture.md](./docs/architecture.md).
- Orientation, IaC model, new-project bootstrap: [README.md](./README.md).
- Required GitHub secrets: `.github/SECRETS.md`.
- Per-agent walkthroughs: `apps/agent-1/README.md`; front-door details: `apps/web-app-1/README.md`.
