# shared stack

Cross-environment shared resources.

## What it owns

- `cloudflare.R2Bucket` `ice-nine-shared-logs` — Logpush archival sink for Workers Logs.
- `cloudflare.WorkersKvNamespace` `ice-nine-shared-config` — small read-mostly config shared across envs.

## What it does NOT own

The Pulumi-state R2 bucket (`ice-nine-pulumi-state`) is a manual bootstrap step — it must exist BEFORE any Pulumi stack can run. See infra/README.md "Bootstrap" section.

## Inputs (Pulumi.shared.yaml)

| Key | Type | Description |
|---|---|---|
| `ice-nine-shared:accountId` | string | Cloudflare account ID |
| `ice-nine-shared:r2Location` | string | R2 region: `apac \| eeur \| enam \| weur \| wnam \| oc` |

## Outputs

| Output | Description |
|---|---|
| `sharedLogsBucketName` | R2 bucket name for logs archival |
| `sharedConfigKvId` | KV namespace ID for shared config |

## Commands

```bash
pulumi stack init shared
pulumi config set ice-nine-shared:accountId <id>
pulumi config set ice-nine-shared:r2Location enam
pulumi preview
pulumi up
```
