# GitHub Actions Secrets & Variables

This file documents every secret / variable each workflow consumes. Secrets
are uppercase repository-scoped GitHub Secrets (or environment-scoped where
noted under **Scope**). Variables (`${{ vars.FOO }}`) are repository-scoped
GitHub Variables and are not sensitive.

## Cloudflare

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `CLOUDFLARE_API_TOKEN` | all deploy / preview / migrations / cleanup / build-and-test (dry-run) workflows; `actions/wrangler-deploy-app`, `actions/pulumi-login`, Claude workflows | repo | Token scoped to Workers Scripts + R2 + KV + Queues + Hyperdrive + Access + DNS write on the target zone. |
| `CLOUDFLARE_ACCOUNT_ID` | all deploy / preview / migrations / cleanup workflows | repo (or `vars.CLOUDFLARE_ACCOUNT_ID` is acceptable) | Used to build the R2 S3 endpoint and to scope wrangler commands. |

## Pulumi state (R2)

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `R2_PULUMI_STATE_ACCESS_KEY_ID` | `actions/pulumi-login` (used by deploy.yml, pull_request.yml, migrations.yml, cleanup-previews.yml, promote-to-prod.yml indirectly) | repo | R2 token's access key ID for the Pulumi state bucket. |
| `R2_PULUMI_STATE_SECRET_ACCESS_KEY` | `actions/pulumi-login` | repo | R2 token's secret access key. |
| `PULUMI_CONFIG_PASSPHRASE` | deploy.yml, pull_request.yml, migrations.yml, cleanup-previews.yml | repo | Pulumi config passphrase. May be left empty if using `PULUMI_CONFIG_PASSPHRASE_FILE` instead — keep it consistent across runs. |

## Neon Postgres

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `NEON_API_KEY` | pull_request.yml, deploy.yml, migrations.yml, cleanup-previews.yml, `actions/neon-branch` | repo | Used to create/delete Neon branches and to authenticate the Neon Pulumi provider. |
| `NEON_PROJECT_ID` | pull_request.yml, cleanup-previews.yml | repo | Neon project containing the parent `main` branch. |

> Per-env DB URLs are not stored as GH secrets — they are read from Pulumi
> stack outputs (`pulumi stack output --show-secrets neonPooledUrl`).
> If you prefer to set them as secrets instead, add:
> `NEON_DATABASE_URL_DEV`, `NEON_DATABASE_URL_STAGING`, `NEON_DATABASE_URL_PROD`
> and replace the resolve-step in `migrations.yml` with `vars` lookups.

## Descope / Auth

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `DESCOPE_PROJECT_ID` | run-system-tests.yml, pull_request.yml (preview deploy) | repo | Public-ish but kept as a secret to avoid project enumeration. |
| `DESCOPE_MANAGEMENT_KEY` | run-system-tests.yml, pull_request.yml, deploy.yml (via `wrangler-deploy-app secrets:`) | repo | Used by system tests to mint Descope sessions; uploaded to API Worker via `wrangler secret put`. |
| `DESCOPE_CLIENT_ID` | run-system-tests.yml | repo | OIDC client ID Cloudflare Access uses to talk to Descope. |
| `DESCOPE_CLIENT_SECRET` | run-system-tests.yml, deploy.yml (uploaded as gateway + API worker secret) | repo | OIDC client secret. In MANAGED Descope mode (default) Pulumi generates this — read it with `pulumi stack output --show-secrets descopeClientSecretOut` on the `global` stack (effective project id: `descopeProjectIdOut`) and set the GH secret from that. |
| `DESCOPE_TEST_USER_ID` | run-system-tests.yml | repo | The synthetic Descope user the test suite logs in as. |

## Slack

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `SLACK_TOKEN` | every workflow that uses `actions/slack-notify` (build-and-test, pull_request, deploy-manually, migrations-manually, promote-to-prod, cleanup-previews, fix-security-alerts, run-system-tests) | repo | Slack bot OAuth token with `chat:write` and `users:read.email`. |

## GitHub App (used by Claude bot workflows)

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `GH_APP_ID` | claude-pr-comment.yml, fix-security-alerts.yml, implement-tickets.yml | repo | GitHub App ID for the bot that pushes Claude's changes. |
| `GH_APP_PRIVATE_KEY` | claude-pr-comment.yml, fix-security-alerts.yml, implement-tickets.yml | repo | PEM-encoded private key for the GitHub App. |
| `CLAUDE_CODE_OAUTH_TOKEN` | fix-security-alerts.yml, implement-tickets.yml | repo | Claude Code subscription token (`claude setup-token`) — deliberately separate from the product's `ANTHROPIC_API_KEY`. |

## Claude / Anthropic

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | claude-pr-comment.yml; deploy.yml (uploaded as agent-1 Worker secret via `wrangler secret put`) | repo | Direct Anthropic API access — replaces the AWS-Bedrock OIDC path the source uses. **Required** for apps/agent-1 (Flue's `anthropic/claude-sonnet-4-6` model). |
| `LINEAR_API_KEY` | claude-pr-comment.yml, fix-security-alerts.yml, implement-tickets.yml, `actions/setup-claude` | repo | Configures the Linear MCP server. **Required** by implement-tickets.yml (reads the "Ready for Claude" queue, reports back to tickets); the workflow skips with a warning without it. Optional repo *variable* `LINEAR_TEAM_ID` restricts the queue to one team. |

## Agent LLM Providers (apps/agent-1)

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | deploy.yml (uploaded to agent-1 Worker via `wrangler secret put`) | repo | **Required**. Consumed by `apps/agent-1` for Flue's `anthropic/claude-sonnet-4-6` model AND by the `WebFetch` tool's Haiku extraction call from `@ice-nine/agent-tools`. Same secret as the one used by the Claude bot workflows — set once at repo scope. `OPENAI_API_KEY` is no longer used (the `AGENT_PROVIDER` toggle was dropped in the Flue migration; Anthropic is the only provider this iteration). |
| `BRAVE_SEARCH_API_KEY` | deploy.yml (uploaded to agent-1 Worker via `wrangler secret put`) | repo | **Optional**. When set, the chat agent's `WebSearch` tool (from `@ice-nine/agent-tools`) hits Brave Search at `https://api.search.brave.com/res/v1/web/search`. If unset, the chat agent simply runs without `WebSearch` in its tool palette. Sign up at <https://api.search.brave.com/>. Forkers wanting Tavily/Exa/etc. copy `packages/agent-tools/src/tools/web-search.ts` and change the fetch call. |
| `INTERNAL_TRIGGER_TOKEN` | deploy.yml (uploaded to worker-app-1 AND agent-1 by `sdlc deploy`) | repo | **Optional, needed for cron-triggered workflows.** Any long random string (`openssl rand -hex 32`, piped into `gh secret set INTERNAL_TRIGGER_TOKEN`). worker-app-1 sends it so agent-1's workflow gate admits the cron relay, which has no CF Access JWT. Unset: the daily `periodic-summary` tick is skipped with a warning. |

## Coralogix (observability)

| Secret | Used by | Scope (repo/env) | Notes |
|---|---|---|---|
| `CORALOGIX_API_KEY` | deploy.yml, pull_request.yml (passed to Pulumi `environment`/`preview` stack steps) | repo | Coralogix management key (EU2). **Must be a Team-owned key** (a personal key gets 403 on team-owned key creation — live-verified 2026-07-20). Used by Pulumi to mint per-env ingestion (send-data) keys and manage alerts/dashboards; NOT uploaded to any Worker directly. Set 2026-07-16. |
| `CORALOGIX_TEAM_ID` | deploy.yml, pull_request.yml (same Pulumi steps) | repo | Coralogix team/account id (numeric, non-sensitive — read from a Team key's own metadata: `cx iam api-keys get <keyId>` → `owner.teamId` (NOT `user_account_id` from `cx iam users search` — that is the user's account id, a different number)). Required owner for the Pulumi-minted send-data keys. Set 2026-07-20. |

> `CORALOGIX_SEND_DATA_KEY` (the per-env ingestion key uploaded to every
> Worker via `wrangler secret put`) is NOT a GitHub secret — it is minted by
> the Pulumi environment/preview stack and read from stack outputs
> (`coralogixSendDataKey`) at deploy time, then masked before use.

## GitHub Variables (non-sensitive)

| Variable | Used by | Notes |
|---|---|---|
| `DEV_APP_URL` | run-system-tests.yml, deploy.yml | Apex URL of the dev app, e.g. `https://dev.example.com`. |
| `STAGING_APP_URL` | run-system-tests.yml | Apex URL of the staging app. |
| `PROD_APP_URL` | run-system-tests.yml | Apex URL of the production app. |
| `APEX_DOMAIN` | pull_request.yml (preview comment) | e.g. `example.com`. Used to render preview links. |

## What got dropped vs the AWS template

The following secrets/vars from the source repo are NOT used in the
Cloudflare port and should be removed from the repository's GH settings
during migration:

- `COGNITO_USER_POOL_ID`, `COGNITO_ADMIN_EMAIL`, `COGNITO_ADMIN_PASSWORD`
  (replaced by Descope-only auth).
- `DESCOPE_TEST_MANAGEMENT_KEY` (renamed to `DESCOPE_MANAGEMENT_KEY`).
- AWS OIDC role (`GithubActionsRole`, `claude-code-dev`) — replaced by
  Cloudflare API token.
- ECR access keys / region — Workers do not use containers.
