/**
 * Cloudflare Account-Owned API token helpers for `sdlc bootstrap`.
 *
 * Uses the REST API directly (native fetch). Equivalent `cf` CLI commands are
 * noted per function — the technical-preview `cf` CLI (npx cf) exposes the same
 * lifecycle (`cf accounts tokens create|delete|permission-groups`), but pinning
 * raw endpoints keeps the bootstrap deterministic and unit-testable.
 *
 * Endpoints (all authenticated with a token carrying `Account API Tokens: Edit`):
 *   GET    /accounts/:id/tokens/permission_groups   (cf accounts tokens permission-groups list)
 *   POST   /accounts/:id/tokens                     (cf accounts tokens create)
 *   DELETE /accounts/:id/tokens/:tokenId            (cf accounts tokens delete)
 *   GET    /zones?name=:name                        (resolve the zone id)
 *   POST   /accounts/:id/r2/buckets                 (create the Pulumi-state bucket)
 *
 * NOTE: OAuth (`cf auth login`) CANNOT mint tokens — verified live, the granted
 * scope set excludes token management (403 [9109]). Bootstrap therefore needs a
 * hand-made token with `Account API Tokens: Edit`; everything else is minted.
 *
 * R2 S3-credential derivation (same trick as infra/src/shared's Logpush token):
 *   access-key-id     = the token's id
 *   secret-access-key = SHA-256 hex of the token's value
 */
import { createHash } from 'node:crypto';

const API = 'https://api.cloudflare.com/client/v4';

export type GroupScope = 'account' | 'zone' | 'r2';

export interface PermissionGroup {
  id: string;
  name: string;
  scopes?: string[];
}

/** A wanted permission group, disambiguated by scope (some names exist twice). */
export interface WantedGroup {
  name: string;
  scope: GroupScope;
}

export interface TokenPolicy {
  effect: 'allow';
  permission_groups: Array<{ id: string }>;
  resources: Record<string, string>;
}

export interface CreatedToken {
  id: string;
  value: string;
}

export interface R2Credentials {
  accessKeyId: string;
  secretAccessKey: string;
}

const SCOPE_MARKER: Record<GroupScope, string> = {
  account: 'com.cloudflare.api.account',
  zone: 'com.cloudflare.api.account.zone',
  r2: 'com.cloudflare.edge.r2.bucket',
};

/**
 * Permission groups baked into the day-to-day project token used by wrangler,
 * Pulumi, and CI. Kept deliberately broad (this one token drives the whole
 * template) but nameable + auditable. Names are exact Cloudflare group names;
 * scope disambiguates the ones that exist for both account and zone.
 */
export const PROJECT_TOKEN_GROUPS: readonly WantedGroup[] = [
  // Workers platform
  { name: 'Workers Scripts Write', scope: 'account' },
  { name: 'Workers KV Storage Write', scope: 'account' },
  // NOTE: this is the ACCOUNT-scoped R2 group; its only valid
  // resource is `account.<id>: '*'` — it cannot be pinned to specific buckets.
  // Per-bucket scoping uses a DIFFERENT group ("Workers R2 Storage Bucket Item
  // Write", r2 scope — see R2_ITEM_WRITE_GROUP), and the target bucket names
  // aren't known at token-mint time (Pulumi/wrangler create them later), so the
  // CI token keeps account-wide R2 here. Tighten if bucket names become fixed.
  { name: 'Workers R2 Storage Write', scope: 'account' },
  { name: 'Queues Write', scope: 'account' },
  { name: 'Hyperdrive Write', scope: 'account' },
  { name: 'Workers Tail Read', scope: 'account' },
  { name: 'Workers Observability Write', scope: 'account' },
  { name: 'Account Settings Read', scope: 'account' },
  // Zero Trust / Access (apps only).
  //
  // "Access: Apps and Policies Write" STAYS: the environment + preview Pulumi
  // stacks create a ZeroTrustAccessApplication per env/PR (see
  // infra/lib/workers/access.ts `createSelfHostedApp`), and CI drives those
  // `pulumi up` runs with this token.
  //
  // SECURITY: "Access: Organizations, Identity Providers, and
  // Groups Write" is deliberately NOT granted. It is only needed to manage the
  // Descope OIDC IdP, which lives in the `global` stack — a one-time setup
  // applied with the human's bootstrap token, NOT by day-to-day CI. Keeping IdP
  // + org write out of the shared CI token removes the ability to tamper with
  // the account's identity providers from any CI run.
  { name: 'Access: Apps and Policies Write', scope: 'account' },
  // Observability / Logpush. NOTE: `Account API Tokens Write` is deliberately
  // NOT here — Cloudflare rejects it on an API-minted token ("sub-token is not
  // allowed to have permissions to manage other tokens", [1001]). The Logpush
  // R2 token is therefore minted by `sdlc bootstrap` (which uses the human's
  // bootstrap token) and fed to the shared stack via config, not auto-minted.
  { name: 'Logs Write', scope: 'account' },
  // Zone-scoped: custom domains (DNS + certs + routes)
  { name: 'Zone Read', scope: 'zone' },
  { name: 'DNS Write', scope: 'zone' },
  { name: 'SSL and Certificates Write', scope: 'zone' },
  { name: 'Workers Routes Write', scope: 'zone' },
  // Zone-scoped: WAF / rate-limiting rulesets. REQUIRED for the front-door
  // rate-limit Ruleset. The environment + preview Pulumi
  // stacks create a zone Ruleset via `POST /zones/:id/rulesets`
  // (infra/lib/workers/ratelimit.ts), which returns 403 Forbidden without
  // this group — blocking every dev deploy.
  //
  // NOTE: `Zone WAF Write` must match the account's permission-groups catalog
  // exactly (maps to dashboard "Zone > WAF > Edit"). If the catalog uses a
  // different exact string on your account, `resolveGroupIds` throws a clear
  // error listing the available groups — verify the name when re-minting.
  { name: 'Zone WAF Write', scope: 'zone' },
];

/** The single group the bucket-scoped R2 state token needs (edge.r2.bucket scope). */
export const R2_ITEM_WRITE_GROUP: WantedGroup = {
  name: 'Workers R2 Storage Bucket Item Write',
  scope: 'r2',
};

interface CfEnvelope<T> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  result: T;
}

async function cfFetch<T>(authToken: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${authToken}`,
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });
  const body = (await res.json()) as CfEnvelope<T>;
  if (!res.ok || !body.success) {
    const msg =
      body.errors?.map((e) => `[${e.code}] ${e.message}`).join('; ') || res.statusText;
    throw new Error(`Cloudflare API ${init?.method ?? 'GET'} ${path} failed: ${msg}`);
  }
  return body.result;
}

export async function listPermissionGroups(
  authToken: string,
  accountId: string,
): Promise<PermissionGroup[]> {
  return cfFetch<PermissionGroup[]>(
    authToken,
    `/accounts/${accountId}/tokens/permission_groups?per_page=1000`,
  );
}

/**
 * Resolve wanted permission-group names to their ids, disambiguating same-named
 * groups by scope. Pure. Throws (listing every miss) if any wanted group is
 * absent — a partial token is worse than a clear failure.
 */
export function resolveGroupIds(
  all: PermissionGroup[],
  wanted: readonly WantedGroup[],
): Record<string, string> {
  const out: Record<string, string> = {};
  const missing: string[] = [];
  for (const w of wanted) {
    const marker = SCOPE_MARKER[w.scope];
    const match = all.find(
      (g) => g.name === w.name && (g.scopes ?? []).some((s) => s === marker),
    );
    if (match) out[`${w.scope}:${w.name}`] = match.id;
    else missing.push(`${w.name} (${w.scope})`);
  }
  if (missing.length) {
    throw new Error(
      `Permission groups not found on this account: ${missing.join(', ')}. ` +
        `The account may not have those products enabled.`,
    );
  }
  return out;
}

/** Build the project token's policies: one account-scoped, one zone-scoped. Pure. */
export function buildProjectTokenPolicies(
  accountId: string,
  zoneId: string,
  resolved: Record<string, string>,
): TokenPolicy[] {
  const accountGroups = PROJECT_TOKEN_GROUPS.filter((g) => g.scope === 'account');
  const zoneGroups = PROJECT_TOKEN_GROUPS.filter((g) => g.scope === 'zone');
  return [
    {
      effect: 'allow',
      permission_groups: accountGroups.map((g) => ({ id: resolved[`account:${g.name}`]! })),
      resources: { [`com.cloudflare.api.account.${accountId}`]: '*' },
    },
    {
      effect: 'allow',
      permission_groups: zoneGroups.map((g) => ({ id: resolved[`zone:${g.name}`]! })),
      resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: '*' },
    },
  ];
}

/**
 * Build the bucket-scoped R2 state token policy. Pure. R2 bucket scopes are
 * TOP-LEVEL resource keys (the API rejects them nested under the account key).
 */
export function buildR2BucketTokenPolicy(
  accountId: string,
  bucketName: string,
  r2ItemWriteGroupId: string,
): TokenPolicy {
  return {
    effect: 'allow',
    permission_groups: [{ id: r2ItemWriteGroupId }],
    resources: {
      [`com.cloudflare.edge.r2.bucket.${accountId}_default_${bucketName}`]: '*',
    },
  };
}

/**
 * Derive the S3-compatible credential pair for an R2 token. Pure.
 *   access-key-id     = token id
 *   secret-access-key = SHA-256 hex of the token value
 */
export function deriveR2S3Credentials(token: CreatedToken): R2Credentials {
  return {
    accessKeyId: token.id,
    secretAccessKey: createHash('sha256').update(token.value).digest('hex'),
  };
}

export async function createAccountToken(
  authToken: string,
  accountId: string,
  name: string,
  policies: TokenPolicy[],
): Promise<CreatedToken> {
  return cfFetch<CreatedToken>(authToken, `/accounts/${accountId}/tokens`, {
    method: 'POST',
    body: JSON.stringify({ name, policies }),
  });
}

export async function deleteAccountToken(
  authToken: string,
  accountId: string,
  tokenId: string,
): Promise<void> {
  await cfFetch(authToken, `/accounts/${accountId}/tokens/${tokenId}`, { method: 'DELETE' });
}

/** Resolve a zone id by name. Throws if the account has no such active zone. */
export async function getZoneId(authToken: string, zoneName: string): Promise<string> {
  const zones = await cfFetch<Array<{ id: string; name: string; status: string }>>(
    authToken,
    `/zones?name=${encodeURIComponent(zoneName)}`,
  );
  const zone = zones[0];
  if (!zone) throw new Error(`Zone "${zoneName}" not found on this account.`);
  return zone.id;
}

/** Create an R2 bucket (idempotent: a 409 "already exists" is treated as success). */
export async function ensureR2Bucket(
  authToken: string,
  accountId: string,
  bucketName: string,
): Promise<void> {
  try {
    await cfFetch(authToken, `/accounts/${accountId}/r2/buckets`, {
      method: 'POST',
      body: JSON.stringify({ name: bucketName }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // 10004 = bucket already exists; treat as idempotent success.
    if (!/already exists|10004/i.test(msg)) throw err;
  }
}
