/**
 * Preview stack — per-PR ephemeral environment.
 *
 * Stack name: `preview-pr-<N>`. CI does `pulumi stack init preview-pr-42 ; pulumi up`
 * on PR open and `pulumi destroy ; pulumi stack rm preview-pr-42` on PR close.
 *
 * References both `global` (zone, IdP, groups) and an upstream `environment` stack
 * (typically staging) for the Neon parent branch ID.
 */
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';
import { previewName, previewGatewayHostname } from '../../lib/naming';
import { createNeonBranch } from '../../lib/workers/neon';
import { createR2Bucket } from '../../lib/workers/r2';
import { createQueuePair } from '../../lib/workers/queues';
import { createSelfHostedApp } from '../../lib/workers/access';
import { createCoralogixResources } from '../../lib/workers/coralogix';

const cfg = new pulumi.Config('ice-nine-preview');
const accountId = cfg.require('accountId');
const globalStackRef = cfg.require('globalStackRef');
const envStackRef = cfg.require('envStackRef');
// Optional override for BRANCH-mode setups (externally-owned Neon project).
// When unset, the project id comes from the referenced env stack's output —
// i.e. the Pulumi-managed per-env project (PROJECT mode).
const neonProjectIdCfg = cfg.get('neonProjectId');
const prNumber = cfg.require('prNumber');
const parentBranch = cfg.get('parentBranch') ?? 'staging';

// The stack name IS the slug (CI creates `organization/ice-nine-preview/<slug>`).
// Never derive/strip from it: a legacy `preview-` strip mangled slugs that
// legitimately start with "preview-", naming resources differently than the
// sdlc teardown expects (leaked queue for PR #2).
const slug = pulumi.getStack();

// ---------------------------------------------------------------------------
// Cross-stack references
// ---------------------------------------------------------------------------
const globalStack = new pulumi.StackReference(globalStackRef);
const envStack = new pulumi.StackReference(envStackRef);

const rootDomain = globalStack.requireOutput('rootDomainOut') as pulumi.Output<string>;
const identityProviderId = globalStack.requireOutput('identityProviderId') as pulumi.Output<string>;
const cfAccessTeam = globalStack.requireOutput('cfAccessTeamOut') as pulumi.Output<string>;

// Fall back to the env stack's neonBranchId if the user didn't override.
const parentBranchId = envStack.requireOutput('neonBranchId') as pulumi.Output<string>;
const neonProjectId = neonProjectIdCfg
  ? pulumi.output(neonProjectIdCfg)
  : (envStack.requireOutput('neonProjectIdOut') as pulumi.Output<string>);

// ---------------------------------------------------------------------------
// Neon: fork a preview branch from the parent (staging by default)
// ---------------------------------------------------------------------------
const previewBranchName = `preview-${slug}`;
const neon = createNeonBranch({
  name: `neon-preview-${slug}`,
  projectId: neonProjectId,
  parentBranchId,
  branchName: previewBranchName,
});

// ---------------------------------------------------------------------------
// agent-1: per-PR R2 bucket + KV namespace.
//
// Mirrors the per-env shape in `infra/src/environment/index.ts`. Agent-1 is
// reached via the gateway hostname under `/agent/*`; no dedicated custom
// domain is wired per PR. Buckets and KV namespaces are cheap and follow the
// same per-slug naming convention as the rest of the preview stack.
// ---------------------------------------------------------------------------
const { bucket: agentOnePreviewBucket } = createR2Bucket({
  accountId,
  name: `agent-1-preview-${slug}`,
  bucketName: previewName(slug, 'agent-1'),
  tempPrefixExpiryDays: 7,
});

const agentOnePreviewKv = new cloudflare.WorkersKvNamespace(`agent-1-preview-${slug}`, {
  accountId,
  title: previewName(slug, 'agent-1'),
});

// ---------------------------------------------------------------------------
// Uploads R2 bucket + cache KV + main work queue (+ DLQ) — per-PR copies of
// the per-env resources that api-app-1 / worker-app-1 / scheduler bind
// ({{R2_BUCKET}}, {{KV_NAMESPACE_ID}} and {{QUEUE_NAME}} in their
// __preview_template blocks).
// ---------------------------------------------------------------------------
const { bucket: uploadsPreviewBucket } = createR2Bucket({
  accountId,
  name: `uploads-preview-${slug}`,
  bucketName: previewName(slug, 'uploads'),
  tempPrefixExpiryDays: 7,
});
const cacheKv = new cloudflare.WorkersKvNamespace(`cache-preview-${slug}`, {
  accountId,
  title: previewName(slug, 'cache'),
});

const queues = createQueuePair({
  accountId,
  envName: slug,
  baseName: 'main',
});

// ---------------------------------------------------------------------------
// Coralogix: per-PR Send-Your-Data ingestion key (gated on CORALOGIX_API_KEY;
// no-ops to zero resources + empty output when that env var is unset).
// Mirrors the per-env wiring in `infra/src/environment/index.ts`.
// ---------------------------------------------------------------------------
const coralogixResources = createCoralogixResources({
  envName: `preview-${slug}`,
  dlqName: queues.dlqName,
  teamId: cfg.get('coralogixTeamId'),
});

// ---------------------------------------------------------------------------
// Hyperdrive: per-PR config pointing at the preview branch
// ---------------------------------------------------------------------------
const hyperdrive = new cloudflare.HyperdriveConfig(`hyperdrive-preview-${slug}`, {
  accountId,
  name: previewName(slug, 'hyperdrive'),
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
// Front-door hostname: <slug>.<root> → web-app-1. api-app-1 + agent-1 are
// internal (service bindings), so they get no per-PR custom domain.
//
// The custom domain itself is NOT managed here: web-app-1's __preview_template
// declares `routes: [{ pattern: "{{PREVIEW_DOMAIN}}", custom_domain: true }]`,
// so wrangler creates the Custom Domain at deploy time — when the per-PR
// worker is guaranteed to exist (no pulumi-up-before-deploy ordering problem).
// ---------------------------------------------------------------------------
const previewHost = pulumi.all([rootDomain]).apply(([d]) => previewGatewayHostname(slug, d));

// ---------------------------------------------------------------------------
// ZeroTrust Access: protect the per-PR front-door hostname (web-app-1).
// No group gate — any user who authenticates via the Descope IdP may enter.
// ---------------------------------------------------------------------------
const access = createSelfHostedApp({
  accountId,
  name: `web-preview-${slug}`,
  domain: previewHost,
  identityProviderId,
  // allowedGroupIds omitted → admit any user via the Descope IdP.
  sessionDuration: '24h',
  autoRedirectToIdentity: true,
});

// ---------------------------------------------------------------------------
// Exports — consumed by CI to write the per-PR wrangler.jsonc env block.
// ---------------------------------------------------------------------------
export const slugOut = slug;
export const prNumberOut = prNumber;
// {{INFR_ENV}} / {{FRONT_DOOR_HOSTNAME}} for the wrangler-env generator —
// same keys the environment stack exports, so one template serves both.
export const infrEnv = `preview-pr-${prNumber}`;
export const frontDoorHostname = previewHost;
export const parentBranchOut = parentBranch;
export const hyperdriveId = hyperdrive.id;
export const agentOneR2BucketName = agentOnePreviewBucket.name;
export const agentOneKvId = agentOnePreviewKv.id;
// `r2BucketName` / `kvId` / `queueName` feed the {{R2_BUCKET}} /
// {{KV_NAMESPACE_ID}} / {{QUEUE_NAME}} tokens in the app preview templates.
export const r2BucketName = uploadsPreviewBucket.name;
export const kvId = cacheKv.id;
export const queueName = queues.mainName;
export const dlqName = queues.dlqName;
export const coralogixSendDataKey = coralogixResources.sendDataKey;
export const neonBranchId = neon.branchId;
export const neonHost = neon.endpointHost;
export const databaseUrl = neon.pooledUrl;
export const directUrl = neon.unpooledUrl;
export const previewUrl = pulumi.interpolate`https://${previewHost}`;
export const previewDomain = previewHost;
export const accessAppId = access.application.id;
export const accessAppAud = access.aud;
export const frontDoorHostnameOut = previewHost;
// Consumed by `sdlc generate-wrangler-env` to fill the web-app-1 preview
// template's {{API_AUD}} + {{TEAM_DOMAIN}} placeholders. There is now a single
// front-door Access app, so its aud IS the web-app-1 CF_ACCESS_AUD.
export const apiAud = access.aud;
export const teamDomain = pulumi.interpolate`${cfAccessTeam}.cloudflareaccess.com`;
