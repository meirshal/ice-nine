# infra/

Cloudflare-native Pulumi infrastructure for `ice-nine`.

This is a multi-project Pulumi setup: each "stack" under `src/<stack>/` is its OWN Pulumi
project with its own `Pulumi.yaml`, `package.json`, `tsconfig.json`, and per-env config
files. The root `infra/package.json` only orchestrates via pnpm scripts.

## Architecture

Four stacks, each independently `pulumi up`-able:

| Stack | Purpose | Stack instances |
|---|---|---|
| `global` | Account-level resources: Descope project + OIDC secret, CF Access OIDC IdP, zone reference (no Access groups — any IdP-authenticated user is admitted) | `global` (one) |
| `shared` | Cross-env shared resources: logs R2 bucket, shared config KV | `shared` (one) |
| `environment` | Per-env Worker bindings: R2, KV, Queues, Neon branch, Hyperdrive, DNS, Access | `dev` / `staging` / `production` |
| `preview` | Per-PR ephemeral envs: Neon preview branch, Hyperdrive, custom domain, Access | `preview-pr-<N>` |

See [docs/architecture.md](../docs/architecture.md) §10 for the full contract.

## Bootstrap (one-time, manual)

### 1. R2 bucket for Pulumi state

Pulumi needs a place to store its state. We use an R2 bucket via the S3-compatible API. This
bucket must be created BEFORE running any `pulumi` command:

```bash
wrangler r2 bucket create ice-nine-pulumi-state
```

Then generate an R2 API token in the Cloudflare dashboard
(Account -> R2 -> Manage API tokens):
- Permissions: **Object Read & Write**
- Buckets: `ice-nine-pulumi-state`

Save the resulting access key ID + secret as GH Actions secrets:
- `R2_PULUMI_STATE_ACCESS_KEY_ID`
- `R2_PULUMI_STATE_SECRET_ACCESS_KEY`

### 2. Cloudflare API token

In the dashboard (My Profile -> API Tokens), create a token with at minimum:

- Account: Workers Scripts (Edit), Workers KV Storage (Edit), Workers R2 Storage (Edit),
  Queues (Edit), Hyperdrive (Edit), Access: Apps & Policies (Edit),
  Access: Organizations, Identity Providers and Groups (Edit), Logs (Edit), Account Settings (Read)
- Zone: DNS (Edit), Zone Settings (Read), Workers Routes (Edit) for the apex zone

Save as `CLOUDFLARE_API_TOKEN` and the account ID as `CLOUDFLARE_ACCOUNT_ID`.

### 3. Neon API key

Generate at https://console.neon.tech/app/settings/api-keys. Save as `NEON_API_KEY`.

## State backend

All stacks share a single R2-backed Pulumi state backend. Set this once per shell:

```bash
export AWS_ACCESS_KEY_ID="$R2_PULUMI_STATE_ACCESS_KEY_ID"
export AWS_SECRET_ACCESS_KEY="$R2_PULUMI_STATE_SECRET_ACCESS_KEY"
export PULUMI_CONFIG_PASSPHRASE=""   # required by Pulumi; empty for non-encrypted backend

pulumi login "s3://ice-nine-pulumi-state?endpoint=<account_id>.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true"
```

(In CI, `pulumi/actions@v6` accepts these as inputs / env vars.)

## Bootstrap order

```
state bucket -> global -> shared -> environment(dev)
                                  -> environment(staging)
                                  -> environment(production)
```

`preview-pr-<N>` stacks are created on-demand by CI when PRs open. They depend on `global`
+ `environment` (the parent env, typically staging).

## Per-stack commands

| Stack | Cwd | Stack init | Configure | Up |
|---|---|---|---|---|
| `global` | `src/global` | `pulumi stack init global` | `pulumi config set ice-nine-global:accountId <id>` ... | `pulumi up` |
| `shared` | `src/shared` | `pulumi stack init shared` | `pulumi config set ice-nine-shared:accountId <id>` | `pulumi up` |
| `environment` | `src/environment` | `pulumi stack init dev` / `staging` / `production` | `pulumi config set ice-nine-environment:accountId <id>` ... | `pulumi up` |
| `preview` | `src/preview` | `pulumi stack init preview-pr-42` (per PR) | `pulumi config set ice-nine-preview:prNumber 42` ... | `pulumi up` |

See each stack's own `README.md` for the complete inputs / outputs reference.

## Outputs reference

| Stack | Output | Description |
|---|---|---|
| `global` | `accountIdOut`, `rootDomainOut`, `zoneId`, `identityProviderId`, `descopeProjectIdOut`, `descopeClientSecretOut` (secret), `cfAccessTeamOut` | Shared identity + zone metadata |
| `shared` | `sharedLogsBucketName`, `sharedConfigKvId` | Shared resources |
| `environment` | `envName`, `bucketName`, `kvId`, `agentOneR2BucketName`, `agentOneKvId`, `queueName`, `dlqName`, `hyperdriveId`, `neonProjectIdOut`, `neonBranchId`, `neonHost`, `databaseUrl` (secret), `directUrl` (secret), `coralogixSendDataKey` (secret), `accessAppId`, `accessAppAud`, `apiAud`, `teamDomain`, `frontDoorHostnameOut` | Inputs for `apps/*/wrangler.jsonc` per-env |
| `preview` | `slugOut`, `hyperdriveId`, `neonBranchId`, `neonHost`, `databaseUrl` (secret), `previewUrl`, `previewDomain`, `accessAppAud` | Inputs for the per-PR wrangler env block |

## Preview lifecycle (CI)

```yaml
# .github/workflows/pull_request.yml (sketch)
on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

jobs:
  open-pr:
    if: github.event.action != 'closed'
    steps:
      - run: pulumi stack init preview-pr-${{ github.event.number }} || true
        working-directory: infra/src/preview
      - run: pulumi up --yes
        working-directory: infra/src/preview
      # ... then wrangler deploy per app with --env preview-pr-${{ github.event.number }}

  close-pr:
    if: github.event.action == 'closed'
    steps:
      - run: pulumi destroy --yes
        working-directory: infra/src/preview
      - run: pulumi stack rm preview-pr-${{ github.event.number }} --yes
        working-directory: infra/src/preview
```

## Neon REST integration

We do NOT use the community `kislerdm/neon` Terraform-bridged Pulumi provider. Instead,
`lib/workers/neon.ts` wraps `command.local.Command` to call Neon's REST API:

- `create` -> `POST /projects/{id}/branches` and captures the JSON in `stdout`
- `delete` -> parses the saved stdout (`$PULUMI_COMMAND_STDOUT`) and `DELETE`s the branch

The `NEON_API_KEY` env var must be set when running `pulumi up` / `pulumi destroy`.

## Type-checking

The root `infra/package.json` exposes `pnpm type-check` which runs `tsc --noEmit` against
all four stacks. Each stack's `tsconfig.json` extends `infra/tsconfig.base.json`.

```bash
pnpm -C infra install
pnpm -C infra type-check
```

## Conventions

- Resource names follow `lib/naming.ts`: `ice-nine-<kind>-<env>[-<suffix>]`.
- Production hostnames drop the env subdomain: `app.example.com` (prod) vs `app-dev.example.com` (non-prod).
- Preview hostnames: `pr-<N>.example.com` (gateway), `api-pr-<N>.example.com`, etc.
- Pulumi owns bindings (R2/KV/Queues/Hyperdrive/Custom Domain/Access). Wrangler owns Worker code + secrets.
