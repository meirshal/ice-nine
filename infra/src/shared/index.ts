/**
 * Shared stack — cross-environment resources.
 *
 * Stack instance name: `shared` (one instance, ever).
 *
 * Owns the shared logs R2 bucket (Logpush archival sink) and a shared config KV namespace.
 * NOT here: the Pulumi-state R2 bucket — that's a manual bootstrap step (chicken-and-egg
 * with the Pulumi backend).
 */
import { createHash } from 'node:crypto';
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';
import { createR2Bucket } from '../../lib/workers/r2';
import { PROJECT_PREFIX } from '../../lib/naming';

const cfg = new pulumi.Config('ice-nine-shared');
const accountId = cfg.require('accountId');
const r2Location = cfg.get('r2Location') ?? 'enam';

// ---------------------------------------------------------------------------
// Shared logs bucket — Logpush jobs (account-level) drop Workers trace events here.
// ---------------------------------------------------------------------------
const logsBucketName = `${PROJECT_PREFIX}-shared-logs`;
const { bucket: logsBucket } = createR2Bucket({
  accountId,
  name: 'shared-logs',
  bucketName: logsBucketName,
  location: r2Location,
  tempPrefixExpiryDays: 0, // logs retained forever (lifecycle managed by Logpush itself)
});

// ---------------------------------------------------------------------------
// Shared config KV namespace — small read-mostly config shared across envs.
// Per-env config goes in per-env KV namespaces.
// ---------------------------------------------------------------------------
const sharedConfigKv = new cloudflare.WorkersKvNamespace('shared-config', {
  accountId,
  title: `${PROJECT_PREFIX}-shared-config`,
});

// ---------------------------------------------------------------------------
// Logpush: account-level Workers trace-events → shared logs R2 bucket.
//
// The destination URI uses Cloudflare's R2 sink format:
//   r2://<bucket>/<prefix>?account-id=<acct>&access-key-id=<id>&secret-access-key=<secret>
//
// R2 credentials — fully Pulumi-managed by default: we mint an ACCOUNT-owned
// Cloudflare API token scoped to Object Read & Write on THIS bucket, and
// derive the S3-compatible pair from it (documented mapping: access-key-id =
// the token's ID, secret-access-key = SHA-256 hex of the token's value). No
// console copy-paste. Requires the provider's own CLOUDFLARE_API_TOKEN to
// carry the account-level "Account API Tokens: Edit" permission; if yours
// doesn't, set the `logpushR2AccessKeyId` / `logpushR2SecretAccessKey` secret
// configs instead and the minting is skipped.
//
// The `{DATE}` macro is filled in by Cloudflare at push time
// (e.g. `r2://.../2026/05/12/`). See:
// https://developers.cloudflare.com/logs/get-started/enable-destinations/r2/
// ---------------------------------------------------------------------------
const logpushKeyIdCfg = cfg.getSecret('logpushR2AccessKeyId');
const logpushKeySecretCfg = cfg.getSecret('logpushR2SecretAccessKey');

function mintLogpushR2Credentials(): {
  accessKeyId: pulumi.Output<string>;
  secretAccessKey: pulumi.Output<string>;
} {
  // "Workers R2 Storage Bucket Item Write" grants object read+write on the
  // buckets listed in the policy's resource scope.
  const r2WriteGroup = cloudflare.getAccountApiTokenPermissionGroupsListOutput({
    accountId,
    name: 'Workers R2 Storage Bucket Item Write',
  });
  const token = new cloudflare.AccountToken('logpush-r2', {
    accountId,
    name: `${PROJECT_PREFIX}-logpush-r2`,
    policies: [
      {
        effect: 'allow',
        permissionGroups: r2WriteGroup.results.apply((rs) =>
          rs.map((r) => ({ id: r.id })),
        ),
        // R2 bucket scopes are TOP-LEVEL resource keys (the API rejects them
        // nested under the account resource).
        resources: logsBucket.name.apply((bucket) =>
          JSON.stringify({
            [`com.cloudflare.edge.r2.bucket.${accountId}_default_${bucket}`]: '*',
          }),
        ),
      },
    ],
  });
  return {
    accessKeyId: token.id,
    secretAccessKey: pulumi.secret(
      token.value.apply((v) => createHash('sha256').update(v).digest('hex')),
    ),
  };
}

// Credential precedence: pulumi secret config → LOGPUSH_R2_* env vars (written
// by `sdlc bootstrap` — API-minted project tokens cannot carry "Account API
// Tokens Write" [error 1001], so auto-minting only works when the provider
// token is hand-made) → auto-mint via AccountToken.
const envKeyId = process.env.LOGPUSH_R2_ACCESS_KEY_ID;
const envKeySecret = process.env.LOGPUSH_R2_SECRET_ACCESS_KEY;
const logpushCreds =
  logpushKeyIdCfg && logpushKeySecretCfg
    ? { accessKeyId: logpushKeyIdCfg, secretAccessKey: logpushKeySecretCfg }
    : envKeyId && envKeySecret
      ? {
          accessKeyId: pulumi.output(envKeyId),
          secretAccessKey: pulumi.secret(envKeySecret),
        }
      : mintLogpushR2Credentials();
const logpushR2AccessKeyId = logpushCreds.accessKeyId;
const logpushR2SecretAccessKey = logpushCreds.secretAccessKey;

const logpushDestinationConf = pulumi
  .all([logsBucket.name, logpushR2AccessKeyId, logpushR2SecretAccessKey])
  .apply(([bucket, ak, sk]) => {
    const qs = new URLSearchParams({
      'account-id': accountId,
      'access-key-id': ak,
      'secret-access-key': sk,
    });
    return `r2://${bucket}/{DATE}/?${qs.toString()}`;
  });

const workersTraceLogpush = new cloudflare.LogpushJob('workers-trace-events', {
  accountId,
  name: `${PROJECT_PREFIX}-workers-trace`,
  dataset: 'workers_trace_events',
  destinationConf: logpushDestinationConf,
  enabled: true,
  maxUploadIntervalSeconds: 30,
  outputOptions: {
    outputType: 'ndjson',
    timestampFormat: 'rfc3339',
  },
});

// ---------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------
export const sharedLogsBucketName = logsBucket.name;
export const sharedConfigKvId = sharedConfigKv.id;
export const workersTraceLogpushId = workersTraceLogpush.id;

// ---------------------------------------------------------------------------
// Per-project cost dashboard. Lives on the SHARED stack because it
// is a single pane over THIS project's environments ("shared" = shared
// across this project's envs/deployables, not across projects — every query
// is filtered to `solution="ice-nine"`; env-scoped dashboards like GenAI
// live on the environment stack instead). Managed by the CoralogixDashboard DYNAMIC
// resource — the bridged coralogix.Dashboard is unusable with content_json
// (see lib/workers/coralogix-dashboard.ts). Gated on CORALOGIX_API_KEY like
// every Coralogix resource; forks without Coralogix stay clean.
// ---------------------------------------------------------------------------
import { CoralogixDashboard, coralogixDomain } from '../../lib/workers/coralogix-dashboard';
import costDashboardContent from '../../lib/workers/cost-dashboard.json';

if (process.env.CORALOGIX_API_KEY) {
  new CoralogixDashboard('dashboard-cost', {
    contentJson: JSON.stringify(costDashboardContent),
    apiKey: pulumi.secret(process.env.CORALOGIX_API_KEY),
    domain: coralogixDomain(),
  });
}
