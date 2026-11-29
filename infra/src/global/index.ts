/**
 * Global stack — Cloudflare-account-level resources.
 *
 * Stack instance name: `global` (one instance, ever).
 *
 * Resources created here outlive any single environment and are referenced via
 * `pulumi.StackReference("organization/ice-nine-global/global")` from the environment
 * and preview stacks.
 */
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';
import { createDescopeProject } from '../../lib/workers/descope';

const cfg = new pulumi.Config('ice-nine-global');
const accountId = cfg.require('accountId');
// `rootDomain` is the CLIENT domain — the base under which this deployment's
// hostnames live (e.g. `demo.example.com` → `dev.demo.example.com`). Each client
// gets its own `rootDomain` (typically a subdomain of the shared zone).
const rootDomain = cfg.require('rootDomain');
// `zoneName` is the registered Cloudflare ZONE that owns `rootDomain`
// (e.g. `example.com`). When rootDomain IS the zone apex (single-tenant setups),
// leave it unset and it defaults to rootDomain. Worker Custom Domains
// auto-issue an Advanced Certificate for each specific hostname, so deep
// subdomains like `dev.demo.example.com` are covered without manual cert work.
const zoneName = cfg.get('zoneName') ?? rootDomain;
const cfAccessTeam = cfg.require('cfAccessTeam');
const descopeProjectIdCfg = cfg.require('descopeProjectId');
// Two Descope modes:
//   MANAGED (default; `descopeManagementKey` secret config set): Pulumi
//   creates a Descope project via the official provider, and mints an access
//   key whose cleartext is the OIDC client_secret — no console copy-paste.
//   The `descopeProjectId` config is only the management key's auth context.
//   MANUAL (`descopeManagementKey` unset): use `descopeClientId` +
//   `descopeClientSecret` configs for a hand-configured project (original
//   behavior).
const descopeManagementKey = cfg.getSecret('descopeManagementKey');

interface DescopeOidcClient {
  projectId: pulumi.Output<string>;
  clientId: pulumi.Output<string>;
  clientSecret: pulumi.Output<string>;
}

function buildDescopeClient(): DescopeOidcClient {
  if (descopeManagementKey) {
    const managed = createDescopeProject({
      name: 'ice-nine-descope',
      // Per-deployment project name; override via config for multi-client use.
      projectName: cfg.get('descopeProjectName') ?? `ice-nine-${rootDomain}`,
      authProjectId: descopeProjectIdCfg,
      managementKey: descopeManagementKey,
      approvedDomains: [
        rootDomain,
        `dev.${rootDomain}`,
        `staging.${rootDomain}`,
        `${cfAccessTeam}.cloudflareaccess.com`,
        'localhost:8787',
      ],
    });
    // Descope OIDC convention: client_id = project id.
    return {
      projectId: managed.projectId,
      clientId: managed.projectId,
      clientSecret: managed.clientSecret,
    };
  }
  return {
    projectId: pulumi.output(descopeProjectIdCfg),
    clientId: pulumi.output(cfg.require('descopeClientId')),
    clientSecret: cfg.requireSecret('descopeClientSecret'),
  };
}

const descopeOidc = buildDescopeClient();

// ---------------------------------------------------------------------------
// Zone reference: the apex zone must already exist in Cloudflare DNS.
// We fetch its zoneId so per-env stacks can use it.
// ---------------------------------------------------------------------------
const zone = cloudflare.getZoneOutput({
  filter: { name: zoneName },
});

// ---------------------------------------------------------------------------
// Descope OIDC identity provider (federated into CF Access).
// ---------------------------------------------------------------------------
const descopeIdp = new cloudflare.ZeroTrustAccessIdentityProvider('descope', {
  accountId,
  name: 'Descope',
  type: 'oidc',
  config: {
    clientId: descopeOidc.clientId,
    clientSecret: descopeOidc.clientSecret,
    authUrl: pulumi.interpolate`https://api.descope.com/oauth2/v1/authorize`,
    tokenUrl: pulumi.interpolate`https://api.descope.com/oauth2/v1/token`,
    certsUrl: pulumi.interpolate`https://api.descope.com/${descopeOidc.projectId}/.well-known/jwks.json`,
    scopes: ['openid', 'email', 'profile'],
    // No custom claim mapping: membership is simply "authenticated via this
    // client's Descope project" (no groups). The single CF Access app on the
    // front-door host gates entry; web-app-1 verifies the JWT (email/sub only).
    pkceEnabled: true,
    emailClaimName: 'email',
  },
});

// ---------------------------------------------------------------------------
// Exports — read by environment + preview stacks.
// ---------------------------------------------------------------------------
export const accountIdOut = accountId;
export const rootDomainOut = rootDomain;
export const zoneId = zone.zoneId;
// The EFFECTIVE Descope project (Pulumi-created in MANAGED mode). System
// tests and Worker secrets must use this id / secret — read them with
// `pulumi stack output --show-secrets` rather than copying from the console.
export const descopeProjectIdOut = descopeOidc.projectId;
export const descopeClientSecretOut = descopeOidc.clientSecret;
export const identityProviderId = descopeIdp.id;
// CF Access team slug — preview/env stacks derive the team domain from it.
export const cfAccessTeamOut = cfAccessTeam;
