import { describe, it, expect } from 'vitest';
import {
  resolveGroupIds,
  buildProjectTokenPolicies,
  buildR2BucketTokenPolicy,
  deriveR2S3Credentials,
  PROJECT_TOKEN_GROUPS,
  type PermissionGroup,
} from '../src/lib/cloudflare-tokens';

// A minimal permission-group catalog covering both scope variants of the
// names that exist twice (Logs Write, SSL and Certificates Write).
const CATALOG: PermissionGroup[] = [
  { id: 'acc-scripts', name: 'Workers Scripts Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-kv', name: 'Workers KV Storage Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-r2', name: 'Workers R2 Storage Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-queues', name: 'Queues Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-hd', name: 'Hyperdrive Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-tail', name: 'Workers Tail Read', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-obs', name: 'Workers Observability Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-settings', name: 'Account Settings Read', scopes: ['com.cloudflare.api.account'] },
  { id: 'acc-access', name: 'Access: Apps and Policies Write', scopes: ['com.cloudflare.api.account'] },
  {
    id: 'acc-idp',
    name: 'Access: Organizations, Identity Providers, and Groups Write',
    scopes: ['com.cloudflare.api.account'],
  },
  { id: 'acc-logs', name: 'Logs Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'zone-logs', name: 'Logs Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'acc-tokens', name: 'Account API Tokens Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'zone-read', name: 'Zone Read', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'zone-dns', name: 'DNS Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'acc-ssl', name: 'SSL and Certificates Write', scopes: ['com.cloudflare.api.account'] },
  { id: 'zone-ssl', name: 'SSL and Certificates Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'zone-routes', name: 'Workers Routes Write', scopes: ['com.cloudflare.api.account.zone'] },
  { id: 'zone-waf', name: 'Zone WAF Write', scopes: ['com.cloudflare.api.account.zone'] },
];

describe('resolveGroupIds', () => {
  it('resolves every project-token group and disambiguates by scope', () => {
    const resolved = resolveGroupIds(CATALOG, PROJECT_TOKEN_GROUPS);
    // Same-named groups picked by the requested scope, not first-match.
    expect(resolved['account:Logs Write']).toBe('acc-logs');
    expect(resolved['zone:SSL and Certificates Write']).toBe('zone-ssl');
    expect(resolved['account:Workers Scripts Write']).toBe('acc-scripts');
    expect(Object.keys(resolved)).toHaveLength(PROJECT_TOKEN_GROUPS.length);
  });

  it('does NOT include the Access Orgs/IdPs/Groups write group', () => {
    // The shared CI token must not be able to manage identity providers or
    // account orgs — that scope belongs to the one-time `global` bootstrap only.
    const names = PROJECT_TOKEN_GROUPS.map((g) => g.name);
    expect(names).not.toContain(
      'Access: Organizations, Identity Providers, and Groups Write',
    );
    // The Access apps group stays (env/preview stacks create Access Apps).
    expect(names).toContain('Access: Apps and Policies Write');
  });

  it('includes the Zone WAF write group for the front-door rate-limit ruleset', () => {
    // The environment/preview stacks create a zone Ruleset via
    // `POST /zones/:id/rulesets` (infra/lib/workers/ratelimit.ts), which 403s
    // without this zone-scoped WAF group.
    const waf = PROJECT_TOKEN_GROUPS.find((g) => g.name === 'Zone WAF Write');
    expect(waf).toBeDefined();
    expect(waf!.scope).toBe('zone');
    const resolved = resolveGroupIds(CATALOG, PROJECT_TOKEN_GROUPS);
    expect(resolved['zone:Zone WAF Write']).toBe('zone-waf');
  });

  it('throws listing every missing group', () => {
    const partial = CATALOG.filter((g) => g.id !== 'acc-hd' && g.id !== 'zone-dns');
    expect(() => resolveGroupIds(partial, PROJECT_TOKEN_GROUPS)).toThrow(
      /Hyperdrive Write \(account\).*DNS Write \(zone\)|DNS Write \(zone\).*Hyperdrive Write \(account\)/s,
    );
  });
});

describe('buildProjectTokenPolicies', () => {
  const resolved = resolveGroupIds(CATALOG, PROJECT_TOKEN_GROUPS);
  const policies = buildProjectTokenPolicies('acct123', 'zone456', resolved);

  it('emits an account policy and a zone policy with the right resource keys', () => {
    expect(policies).toHaveLength(2);
    expect(policies[0]!.resources).toEqual({ 'com.cloudflare.api.account.acct123': '*' });
    expect(policies[1]!.resources).toEqual({ 'com.cloudflare.api.account.zone.zone456': '*' });
  });

  it('routes each group to the policy matching its scope', () => {
    const accIds = policies[0]!.permission_groups.map((p) => p.id);
    const zoneIds = policies[1]!.permission_groups.map((p) => p.id);
    expect(accIds).toContain('acc-scripts');
    expect(accIds).toContain('acc-logs');
    expect(zoneIds).toContain('zone-dns');
    expect(zoneIds).toContain('zone-routes');
    // No cross-contamination.
    expect(accIds).not.toContain('zone-dns');
    expect(zoneIds).not.toContain('acc-scripts');
  });
});

describe('buildR2BucketTokenPolicy', () => {
  it('scopes to a top-level edge.r2.bucket resource key', () => {
    const policy = buildR2BucketTokenPolicy('acct123', 'my-bucket', 'grp-r2');
    expect(policy.permission_groups).toEqual([{ id: 'grp-r2' }]);
    expect(policy.resources).toEqual({
      'com.cloudflare.edge.r2.bucket.acct123_default_my-bucket': '*',
    });
  });
});

describe('deriveR2S3Credentials', () => {
  it('maps token id → access key and sha256(value) → secret', () => {
    const creds = deriveR2S3Credentials({ id: 'tok-id', value: 'tok-value' });
    expect(creds.accessKeyId).toBe('tok-id');
    // sha256("tok-value") — stable, precomputed.
    expect(creds.secretAccessKey).toBe(
      '7401b60ed785119d22eaa47b8545fdbe9e838dbbbafc29a981bc35283b73463f',
    );
    expect(creds.secretAccessKey).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('decideRemoteAction', () => {
  it('adds + pushes when there is no origin', async () => {
    const { decideRemoteAction } = await import('../src/commands/bootstrap');
    expect(decideRemoteAction(null, 'me/new-repo')).toBe('add-and-push');
  });

  it('pushes when origin already points at the repo (ssh or https, .git or not)', async () => {
    const { decideRemoteAction } = await import('../src/commands/bootstrap');
    expect(decideRemoteAction('git@github.com:me/new-repo.git', 'me/new-repo')).toBe('push');
    expect(decideRemoteAction('https://github.com/me/new-repo', 'me/new-repo')).toBe('push');
  });

  it('leaves an origin that points elsewhere (e.g. the template remote)', async () => {
    const { decideRemoteAction } = await import('../src/commands/bootstrap');
    expect(decideRemoteAction('https://github.com/upstream/template.git', 'me/new-repo')).toBe('leave');
  });
});
