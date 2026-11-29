/**
 * Environment stack — per-env resources (dev / staging / production).
 *
 * Stack name == environment name. Read once via `pulumi.getStack()` and used as the env
 * slug throughout. Production normalizes to `prod` for hostname purposes.
 *
 * This stack references outputs from the `global` stack (zone, IdP, groups).
 */
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';
import { cfName, gatewayHostname } from '../../lib/naming';
import { createR2Bucket } from '../../lib/workers/r2';
import { createQueuePair } from '../../lib/workers/queues';
import { createNeonBranch, createNeonProject } from '../../lib/workers/neon';
import { createSelfHostedApp } from '../../lib/workers/access';
import { createCoralogixResources } from '../../lib/workers/coralogix';
import { createFrontDoorRateLimit } from '../../lib/workers/ratelimit';

const cfg = new pulumi.Config('ice-nine-environment');
const accountId = cfg.require('accountId');
const globalStackRef = cfg.require('globalStackRef');
// Neon has two modes (see the Neon section below):
//   - both set   → BRANCH mode: branch off an existing, externally-owned project
//   - both unset → PROJECT mode: Pulumi creates and owns a per-env project
const neonProjectIdCfg = cfg.get('neonProjectId');
const neonParentBranchIdCfg = cfg.get('neonParentBranchId');
const r2Location = cfg.get('r2Location') ?? 'enam';

// Stack name drives env slug. `production` -> `prod` for hostnames; everything else passes through.
const stackName = pulumi.getStack();
const env = stackName === 'production' ? 'prod' : stackName;

// ---------------------------------------------------------------------------
// Cross-stack references (global)
// ---------------------------------------------------------------------------
const globalStack = new pulumi.StackReference(globalStackRef);
const rootDomain = globalStack.requireOutput('rootDomainOut') as pulumi.Output<string>;
const identityProviderId = globalStack.requireOutput('identityProviderId') as pulumi.Output<string>;
const cfAccessTeam = globalStack.requireOutput('cfAccessTeamOut') as pulumi.Output<string>;
const zoneId = globalStack.requireOutput('zoneId') as pulumi.Output<string>;

// ---------------------------------------------------------------------------
// R2: uploads bucket (shared by api-app-1 + worker-app-1)
// ---------------------------------------------------------------------------
const uploadsBucketName = cfName(env, 'uploads');
// Tightened CORS: allow only the exact front-door origin (the same hostname the
// stack computes via `gatewayHostname`), not the whole `*.<rootDomain>` wildcard.
// The browser upload path is a presigned PUT (query-signed SigV4), so we allow
// only GET/PUT/HEAD and the `content-type` header — no POST/DELETE, no x-amz-* headers.
const corsOriginsList = pulumi
  .all([rootDomain])
  .apply(([d]) => [
    `https://${gatewayHostname(env, d)}`,
    'http://localhost:8787', // local R2 dev
  ]);

const { bucket: uploadsBucket } = createR2Bucket({
  accountId,
  name: `uploads-${env}`,
  bucketName: uploadsBucketName,
  location: r2Location,
  tempPrefixExpiryDays: 7,
});

// Apply CORS separately since the helper's `corsAllowedOrigins` is a plain string[] and we
// need an Output for the rootDomain interpolation. Use the bucket name from the resource.
const uploadsBucketCors = new cloudflare.R2BucketCors(`uploads-${env}-cors`, {
  accountId,
  bucketName: uploadsBucket.name,
  rules: [
    {
      allowed: {
        origins: corsOriginsList,
        methods: ['GET', 'PUT', 'HEAD'],
        headers: ['content-type'],
      },
      maxAgeSeconds: 3600,
    },
  ],
});

// ---------------------------------------------------------------------------
// KV: cache namespace
// ---------------------------------------------------------------------------
const cacheKv = new cloudflare.WorkersKvNamespace(`cache-${env}`, {
  accountId,
  title: cfName(env, 'cache'),
});

// ---------------------------------------------------------------------------
// agent-1: per-env R2 bucket + KV namespace.
//
// The agent's Durable Object owns its own SQLite-backed conversational state,
// but it still needs an R2 bucket for the `r2Upload` / `r2Get` tools and a KV
// namespace for cross-instance memoization / config.
//
// Routing: agent-1 is reached via the gateway hostname under `/agent/*` —
// see apps/gateway/src/router.ts. We deliberately do NOT wire a dedicated
// `agent-1.<env>.<root>` custom domain; gateway-only access keeps the auth
// surface single-front-door and avoids a second Access Application per env.
// ---------------------------------------------------------------------------
const { bucket: agentOneBucket } = createR2Bucket({
  accountId,
  name: `agent-1-${env}`,
  bucketName: cfName(env, 'agent-1'),
  location: r2Location,
  tempPrefixExpiryDays: 7,
});

const agentOneKv = new cloudflare.WorkersKvNamespace(`agent-1-${env}`, {
  accountId,
  title: cfName(env, 'agent-1'),
});

// ---------------------------------------------------------------------------
// Queues: main work queue + DLQ
// ---------------------------------------------------------------------------
const queues = createQueuePair({
  accountId,
  envName: env,
  baseName: 'main',
});

// ---------------------------------------------------------------------------
// Coralogix: per-env Send-Your-Data ingestion key (gated on CORALOGIX_API_KEY;
// no-ops to zero resources + empty output when that env var is unset).
// ---------------------------------------------------------------------------
const coralogixResources = createCoralogixResources({
  envName: env,
  dlqName: queues.dlqName,
  teamId: cfg.get('coralogixTeamId'),
  // Alerts + the GenAI dashboard are environment-stack-only (dev/staging/
  // prod) — preview stacks keep just the Send-Your-Data key.
  createAlertsAndDashboard: true,
});

// ---------------------------------------------------------------------------
// Neon: the per-env database, in one of two modes (both via REST API):
//
//   PROJECT mode (default; `neonProjectId` config unset): Pulumi creates and
//   owns a per-env Neon project (`ice-nine-<env>`) and uses its default
//   main branch directly. The project resource is `protect: true` — deleting
//   it requires an explicit `pulumi state unprotect` first, because the
//   project holds ALL data.
//
//   BRANCH mode (`neonProjectId` + `neonParentBranchId` both set): branch off
//   an existing, externally-owned project. Use this when the Neon project is
//   shared or managed outside Pulumi.
// ---------------------------------------------------------------------------
interface NeonDb {
  projectId: pulumi.Output<string>;
  branchId: pulumi.Output<string>;
  endpointHost: pulumi.Output<string>;
  roleName: pulumi.Output<string>;
  rolePassword: pulumi.Output<string>;
  pooledUrl: pulumi.Output<string>;
  unpooledUrl: pulumi.Output<string>;
}

function buildNeonDb(): NeonDb {
  if (neonProjectIdCfg && neonParentBranchIdCfg) {
    const branch = createNeonBranch({
      name: `neon-${env}`,
      projectId: neonProjectIdCfg,
      parentBranchId: neonParentBranchIdCfg,
      branchName: `main-${env}`,
    });
    return {
      projectId: pulumi.output(neonProjectIdCfg),
      branchId: branch.branchId,
      endpointHost: branch.endpointHost,
      roleName: branch.roleName,
      rolePassword: branch.rolePassword,
      pooledUrl: branch.pooledUrl,
      unpooledUrl: branch.unpooledUrl,
    };
  }
  if (neonProjectIdCfg || neonParentBranchIdCfg) {
    throw new Error(
      'ice-nine-environment: set BOTH neonProjectId and neonParentBranchId (branch mode) or NEITHER (Pulumi-managed project mode).',
    );
  }
  const project = createNeonProject({
    name: `neon-project-${env}`,
    projectName: `ice-nine-${env}`,
  });
  return {
    projectId: project.projectId,
    branchId: project.mainBranchId,
    endpointHost: project.endpointHost,
    roleName: project.roleName,
    rolePassword: project.rolePassword,
    pooledUrl: project.pooledUrl,
    unpooledUrl: project.unpooledUrl,
  };
}

const neon = buildNeonDb();

// ---------------------------------------------------------------------------
// Hyperdrive: origin = Neon UNPOOLED endpoint
// ---------------------------------------------------------------------------
const hyperdrive = new cloudflare.HyperdriveConfig(`hyperdrive-${env}`, {
  accountId,
  name: cfName(env, 'hyperdrive'),
  origin: {
    scheme: 'postgres',
    host: neon.endpointHost,
    port: 5432,
    database: 'neondb',
    user: neon.roleName,
    password: neon.rolePassword,
  },
});

// ---------------------------------------------------------------------------
// Custom domains for the three public Workers (gateway, api, web).
// Worker code itself is deployed by wrangler — Pulumi only owns the domain binding.
// Production drops the env subdomain; non-prod hostnames look like:
//   <env>.<root>          gateway
//   api-<env>.<root>      api
//   app-<env>.<root>      web
// ---------------------------------------------------------------------------
// Single public front door → web-app-1. api-app-1 + agent-1 are internal
// (reached via service bindings), so they get no custom domain.
//
// The custom domain itself is NOT managed here: web-app-1's wrangler.jsonc
// declares `routes: [{ pattern: <front-door-host>, custom_domain: true }]`,
// so wrangler creates the Custom Domain (DNS record + Advanced Certificate)
// at deploy time — when the worker is guaranteed to exist. That removes the
// chicken-and-egg between `pulumi up` (which used to bind the domain to a
// not-yet-deployed script) and `wrangler deploy`. Pulumi only exports the
// deterministic hostname for the Access app + CI substitution.
const frontDoorHost = pulumi.all([rootDomain]).apply(([d]) => gatewayHostname(env, d));

// ---------------------------------------------------------------------------
// ZeroTrust Access: protect the single front-door hostname (web-app-1).
// No group gate — any user who authenticates via the client's Descope IdP may
// enter. web-app-1 proxies /agent to agent-1 and calls api-app-1 (both
// internal) over service bindings.
// ---------------------------------------------------------------------------
const access = createSelfHostedApp({
  accountId,
  name: `web-${env}`,
  domain: frontDoorHost,
  identityProviderId,
  // allowedGroupIds omitted → admit any user via the Descope IdP.
  sessionDuration: '24h',
  autoRedirectToIdentity: true,
});

// ---------------------------------------------------------------------------
// WAF rate limiting: protect the front-door hostname at the edge.
//
// A conservative per-client-IP limit (100 req / 10s, 60s block) applied on the
// zone in the `http_ratelimit` phase, scoped to the front-door host. Abusive
// clients are blocked before requests reach web-app-1. Per-user token budgets /
// queue-admission caps / in-Worker limits are deferred.
// ---------------------------------------------------------------------------
const frontDoorRateLimit = createFrontDoorRateLimit({
  zoneId,
  name: `front-door-ratelimit-${env}`,
  frontDoorHost,
  requestsPerPeriod: 100,
  periodSeconds: 10,
  mitigationTimeoutSeconds: 60,
});

// ---------------------------------------------------------------------------
// Exports — consumed by CI (to populate wrangler.jsonc per-env blocks).
// ---------------------------------------------------------------------------
export const envName = env;
// {{INFR_ENV}} for the wrangler-env generator (preview stack exports its own).
export const infrEnv = env;
export const bucketName = uploadsBucket.name;
// Generator alias: {{R2_BUCKET}} maps from `r2BucketName`.
export const r2BucketName = uploadsBucket.name;
export const kvId = cacheKv.id;
export const agentOneR2BucketName = agentOneBucket.name;
export const agentOneKvId = agentOneKv.id;
export const queueName = queues.mainName;
export const dlqName = queues.dlqName;
export const coralogixSendDataKey = coralogixResources.sendDataKey;
export const hyperdriveId = hyperdrive.id;
export const neonProjectIdOut = neon.projectId;
export const neonBranchId = neon.branchId;
export const neonHost = neon.endpointHost;
export const databaseUrl = neon.pooledUrl;
export const directUrl = neon.unpooledUrl;
export const accessAppId = access.application.id;
export const accessAppAud = access.aud;
// Consumed by `sdlc generate-wrangler-env` ({{API_AUD}} / {{TEAM_DOMAIN}}) when
// deploy.yml hydrates the per-env wrangler blocks — mirrors the preview stack.
export const apiAud = access.aud;
export const teamDomain = pulumi.interpolate`${cfAccessTeam}.cloudflareaccess.com`;
// The single public front-door hostname (web-app-1). Deterministic from the
// env + root domain, so exported regardless of whether the domain BINDING has
// been created yet. `webHostnameOut` kept as a back-compat alias.
export const frontDoorHostnameOut = frontDoorHost;
// {{FRONT_DOOR_HOSTNAME}} — web-app-1's routes pattern (both stacks export it).
export const frontDoorHostname = frontDoorHost;
export const webHostnameOut = frontDoorHost;

// Keep TS happy about the CORS resource (referenced for side effects only).
export const uploadsBucketCorsId = uploadsBucketCors.id;
// Front-door rate-limit ruleset id (edge WAF).
export const frontDoorRateLimitRulesetId = frontDoorRateLimit.ruleset.id;
