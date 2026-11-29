# environment stack

Per-environment resources. One stack instance per env: `dev`, `staging`, `production`.

The stack name is read via `pulumi.getStack()` and used as the env slug throughout
(`production` is normalized to `prod` for hostname purposes).

## What it owns

- `cloudflare.R2Bucket` `ice-nine-uploads-<env>` + CORS rules + 7-day temp/ lifecycle
- `cloudflare.WorkersKvNamespace` `ice-nine-cache-<env>`
- agent-1 resources: `cloudflare.R2Bucket` `ice-nine-agent-1-<env>` + KV `ice-nine-agent-1-<env>`
- `cloudflare.Queue` x 2 — main `ice-nine-main-<env>` + DLQ `ice-nine-main-<env>-dlq`
- Neon database (via `local.Command` -> REST): **PROJECT mode** (default, `neonProjectId`/`neonParentBranchId` unset) creates a per-env Neon project `ice-nine-<env>` with `protect: true`; **BRANCH mode** (both set) branches off an externally-owned project
- `cloudflare.HyperdriveConfig` — origin = Neon UNPOOLED URL
- `cloudflare.ZeroTrustAccessApplication` + `ZeroTrustAccessPolicy` `web-<env>` on the front-door host (`<env>.<rootDomain>`, prod `app.<rootDomain>`) — admits any Descope-IdP-authenticated user, no groups
- WAF rate-limit ruleset on the front-door host (`front-door-ratelimit-<env>`, 100 req / 10 s per IP+colo)
- Coralogix Send-Your-Data key + alerts (only when `CORALOGIX_API_KEY` is set at apply time)

The front-door Custom Domain is NOT owned here — wrangler creates it at deploy
time from web-app-1's `routes: [{ pattern, custom_domain: true }]`.

## Cross-stack references

Reads outputs from `global` (via `Pulumi.<env>.yaml::ice-nine-environment:globalStackRef`):
`rootDomainOut`, `zoneId`, `identityProviderId`, `cfAccessTeamOut`.

## Inputs (Pulumi.<env>.yaml)

| Key | Type | Description |
|---|---|---|
| `ice-nine-environment:accountId` | string | Cloudflare account ID |
| `ice-nine-environment:globalStackRef` | string | e.g. `organization/ice-nine-global/global` |
| `ice-nine-environment:neonProjectId` | string | Optional — set with `neonParentBranchId` to select BRANCH mode |
| `ice-nine-environment:neonParentBranchId` | string | Optional — Neon parent branch ID (`br-...`), BRANCH mode |
| `ice-nine-environment:r2Location` | string | R2 region |
| `ice-nine-environment:coralogixTeamId` | string | Coralogix team id (or `CORALOGIX_TEAM_ID` env) — needed when `CORALOGIX_API_KEY` is set |

## Outputs

| Output | Description |
|---|---|
| `envName` / `infrEnv` | Resolved env slug (`dev`, `staging`, `prod`) |
| `bucketName` / `r2BucketName` | R2 uploads bucket name |
| `kvId` | KV cache namespace ID |
| `agentOneR2BucketName`, `agentOneKvId` | agent-1 R2 bucket + KV namespace |
| `queueName` / `dlqName` | Queue names |
| `hyperdriveId` | Hyperdrive config ID |
| `neonProjectIdOut`, `neonBranchId`, `neonHost` | Neon connection details (preview stack inherits the project id) |
| `databaseUrl`, `directUrl` | Pooled & unpooled Postgres URLs (secret) |
| `accessAppId`, `accessAppAud`, `apiAud`, `teamDomain` | Access app metadata for Worker JWT verification |
| `frontDoorHostname` / `frontDoorHostnameOut` / `webHostnameOut` | Front-door hostname |
| `coralogixSendDataKey` | Per-env Coralogix ingestion key (secret; empty when Coralogix is off) |
| `frontDoorRateLimitRulesetId` | WAF rate-limit ruleset id |

## Commands

```bash
# One-time per env
pulumi stack init dev
pulumi stack init staging
pulumi stack init production

# Configure (per stack)
pulumi -s dev config set ice-nine-environment:accountId <id>
# ... etc

# Apply
pulumi -s dev up
pulumi -s staging up
pulumi -s production up
```

## Required env vars at apply time

- `CLOUDFLARE_API_TOKEN`
- `NEON_API_KEY` (for the local.Command that creates the Neon project/branch)
- Optional: `CORALOGIX_API_KEY` + `CORALOGIX_TEAM_ID` (+ `CORALOGIX_ENV`, default `EU2`) — enables the Coralogix key + alerts
