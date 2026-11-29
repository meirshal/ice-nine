# preview stack

Per-PR ephemeral preview environment. One stack instance per open PR, named `preview-pr-<N>`.

## What it owns (per PR)

- Neon branch `preview-pr-<N>` forked from `staging`
- `cloudflare.HyperdriveConfig` pointed at the preview branch
- `cloudflare.WorkersCustomDomain` for `pr-<N>.<root>` -> `ice-nine-gateway-pr-<N>` worker
- `cloudflare.ZeroTrustAccessApplication` + `ZeroTrustAccessPolicy`

## CI lifecycle

```bash
# PR open
pulumi stack init preview-pr-42
pulumi config set ice-nine-preview:accountId <id>
pulumi config set ice-nine-preview:prNumber 42
pulumi config set ice-nine-preview:parentBranch staging
pulumi up --yes

# PR close
pulumi destroy --yes
pulumi stack rm preview-pr-42 --yes
```

## Cross-stack references

- `global` (via `globalStackRef`) — zone, IdP, groups
- `environment/staging` (via `envStackRef`) — Neon parent branch ID

## Inputs (Pulumi.preview.yaml template)

| Key | Type | Description |
|---|---|---|
| `ice-nine-preview:accountId` | string | Cloudflare account ID |
| `ice-nine-preview:globalStackRef` | string | e.g. `organization/ice-nine-global/global` |
| `ice-nine-preview:envStackRef` | string | e.g. `organization/ice-nine-environment/staging` |
| `ice-nine-preview:neonProjectId` | string | Neon project ID |
| `ice-nine-preview:prNumber` | string | PR number, drives the slug |
| `ice-nine-preview:parentBranch` | string | `staging` (default) or `dev` |

## Outputs

| Output | Description |
|---|---|
| `slugOut` | Stack-derived PR slug |
| `hyperdriveId` | Hyperdrive config for the preview Worker |
| `neonBranchId`, `neonHost` | Neon details |
| `databaseUrl`, `directUrl` | Pooled & unpooled Postgres URLs (secret) |
| `previewUrl`, `previewDomain` | Public URL of the preview environment |
| `accessAppId`, `accessAppAud` | Access app metadata |

## Required env vars

- `CLOUDFLARE_API_TOKEN`
- `NEON_API_KEY`
