/**
 * Helpers to create CF Access self-hosted applications + policies with consistent rules.
 *
 *
 * In @pulumi/cloudflare v6, `ZeroTrustAccessPolicy` is an account-level resource that no
 * longer takes an `applicationId`. To attach it to an Application, pass the policy's `.id`
 * inside the Application's `policies` array.
 */
import * as pulumi from '@pulumi/pulumi';
import * as cloudflare from '@pulumi/cloudflare';

export interface CreateSelfHostedAppArgs {
  /** Cloudflare account ID. */
  accountId: pulumi.Input<string>;
  /** Logical name (used as the Pulumi resource name; also stored as Access app name). */
  name: string;
  /** Fully-qualified domain to protect, e.g. `app-dev.example.com`. */
  domain: pulumi.Input<string>;
  /** Descope (or other) Identity Provider ID created in the global stack. */
  identityProviderId: pulumi.Input<string>;
  /**
   * Access Group ID(s) that grant admission (OR-combined). When omitted or
   * empty, admission is granted to ANY user who authenticates via
   * `identityProviderId` (no group gate) — the group-less BFF model.
   */
  allowedGroupIds?: pulumi.Input<pulumi.Input<string>[]>;
  /** Session duration, e.g. `'24h'`. Defaults to `'24h'`. */
  sessionDuration?: pulumi.Input<string>;
  /** Whether to auto-redirect users straight to the IdP (skip the org picker). */
  autoRedirectToIdentity?: pulumi.Input<boolean>;
}

export interface SelfHostedAppResult {
  application: cloudflare.ZeroTrustAccessApplication;
  policy: cloudflare.ZeroTrustAccessPolicy;
  /** The Access `aud` tag, used by Workers to verify the JWT. */
  aud: pulumi.Output<string>;
}

/**
 * Create a self-hosted Access application + an allow-policy.
 *
 * The policy is created first (as an account-scoped resource), then the Application is
 * created with a reference to that policy's ID in its `policies` array. When
 * `allowedGroupIds` is provided the `include` rules use `group: { id: ... }` for each
 * Access Group; when omitted/empty the include is `loginMethod: { id: <idp> }`, admitting
 * any user who authenticates via the given identity provider (group-less model).
 */
export function createSelfHostedApp(args: CreateSelfHostedAppArgs): SelfHostedAppResult {
  const sessionDuration = args.sessionDuration ?? '24h';
  const autoRedirect = args.autoRedirectToIdentity ?? true;

  const includes = pulumi
    .all([args.allowedGroupIds ?? [], args.identityProviderId])
    .apply(([ids, idpId]) =>
      ids.length > 0
        ? ids.map((id) => ({ group: { id } }))
        : [{ loginMethod: { id: idpId } }],
    );

  const policy = new cloudflare.ZeroTrustAccessPolicy(`${args.name}-allow`, {
    accountId: args.accountId,
    name: `${args.name}-allow`,
    decision: 'allow',
    includes,
  });

  const application = new cloudflare.ZeroTrustAccessApplication(args.name, {
    accountId: args.accountId,
    name: args.name,
    domain: args.domain,
    type: 'self_hosted',
    sessionDuration,
    allowedIdps: [args.identityProviderId as pulumi.Input<string>],
    autoRedirectToIdentity: autoRedirect,
    httpOnlyCookieAttribute: true,
    policies: [{ id: policy.id }],
  });

  return { application, policy, aud: application.aud };
}
