/**
 * Descope project + OIDC-client-secret management via the OFFICIAL
 * `@descope/pulumi-descope` provider (unlike Neon, Descope ships a first-party
 * Pulumi provider, so no REST-curl wrapper is needed).
 *
 * Two resources:
 *
 *  1. `descope.Project` — a Pulumi-owned Descope project holding the template's
 *     auth config. Approved domains govern which hosts Descope will redirect
 *     back to, so the CF Access team domain and the app hostnames must be
 *     listed.
 *
 *  2. `DescopeAccessKey` (dynamic provider over `@descope/node-sdk`) — mints a
 *     Descope access key whose CLEARTEXT is what Descope's OIDC federation
 *     uses as the `client_secret` (the `client_id` is the project id). The
 *     cleartext exists only in the create response; Pulumi state (encrypted by
 *     the passphrase) is its home. This removes the manual "copy the client
 *     secret from the console" step entirely.
 *
 * Auth: both need a COMPANY-scoped management key (Descope Console → Company →
 * Management Keys), provided as the `descopeManagementKey` secret config.
 */
import * as pulumi from '@pulumi/pulumi';
import * as descope from '@descope/pulumi-descope';

// `@descope/node-sdk` is ESM-only; the infra stacks compile as CommonJS under
// ts-node, so a top-level `import` produces a failing `require()` and even a
// `typeof import(...)` type reference trips CJS module resolution (TS1542).
// Load it with a runtime dynamic `import()` and a structural type for just the
// management surface we use.
type DescopeClientFactory = (opts: { projectId: string; managementKey: string }) => {
  management: {
    accessKey: {
      create: (
        name: string,
        expireTime: number,
        roles?: unknown[],
        tenants?: unknown[],
      ) => Promise<{
        ok: boolean;
        error?: { errorMessage?: string };
        data?: { key?: { id?: string }; cleartext?: string };
      }>;
      delete: (id: string) => Promise<unknown>;
    };
  };
};

async function loadDescopeClient(): Promise<DescopeClientFactory> {
  const mod = (await import('@descope/node-sdk')) as { default: DescopeClientFactory };
  return mod.default;
}

interface AccessKeyInputs {
  projectId: string;
  managementKey: string;
  keyName: string;
}

interface AccessKeyOutputs extends AccessKeyInputs {
  keyId: string;
  cleartext: string;
}

const accessKeyProvider: pulumi.dynamic.ResourceProvider = {
  async create(inputs: AccessKeyInputs): Promise<pulumi.dynamic.CreateResult<AccessKeyOutputs>> {
    const DescopeClient = await loadDescopeClient();
    const client = DescopeClient({
      projectId: inputs.projectId,
      managementKey: inputs.managementKey,
    });
    const resp = await client.management.accessKey.create(
      inputs.keyName,
      0, // expireTime: 0 = never
      [],
      [],
    );
    if (!resp.ok) {
      throw new Error(
        `Failed to create Descope access key: ${resp.error?.errorMessage ?? 'unknown error'}`,
      );
    }
    return {
      id: resp.data?.key?.id ?? '',
      outs: {
        ...inputs,
        keyId: resp.data?.key?.id ?? '',
        cleartext: resp.data?.cleartext ?? '',
      },
    };
  },

  async delete(id: string, props: AccessKeyOutputs): Promise<void> {
    try {
      const DescopeClient = await loadDescopeClient();
      const client = DescopeClient({
        projectId: props.projectId,
        managementKey: props.managementKey,
      });
      await client.management.accessKey.delete(id);
    } catch (err) {
      // Key may already be gone; deletion failure shouldn't block a destroy.
      console.warn(`Warning: failed to delete Descope access key ${id}: ${err}`);
    }
  },
};

export class DescopeAccessKey extends pulumi.dynamic.Resource {
  public readonly keyId!: pulumi.Output<string>;
  /** Cleartext access key — the OIDC client_secret. Treat as a secret. */
  public readonly cleartext!: pulumi.Output<string>;

  constructor(
    name: string,
    args: {
      projectId: pulumi.Input<string>;
      managementKey: pulumi.Input<string>;
      keyName: pulumi.Input<string>;
    },
    opts?: pulumi.CustomResourceOptions,
  ) {
    super(accessKeyProvider, name, { keyId: undefined, cleartext: undefined, ...args }, opts);
  }
}

export interface CreateDescopeProjectArgs {
  /** Pulumi resource name prefix. */
  name: string;
  /** Descope project display name (e.g. `ice-nine` or a per-client name). */
  projectName: string;
  /**
   * A COMPANY-scoped management key's project (its auth context). This is NOT
   * the project Pulumi creates — the created project gets its own id, exposed
   * as `projectId` on the result.
   */
  authProjectId: pulumi.Input<string>;
  /**
   * Company-scoped management key with `project-asset-mgmt-read-write`. Must be
   * a COMPANY management key (Descope Console → Company → Management Keys) so
   * it can manage assets in the newly-created project, not just the one it was
   * minted in.
   */
  managementKey: pulumi.Input<string>;
  /** Hosts Descope may redirect back to (CF Access team domain + app hosts). */
  approvedDomains: pulumi.Input<string>[];
}

export interface DescopeProjectResult {
  project: descope.Project;
  /** The Pulumi-created project's id — the OIDC client_id. */
  projectId: pulumi.Output<string>;
  /** Access-key cleartext — the OIDC client_secret. Already secret-wrapped. */
  clientSecret: pulumi.Output<string>;
}

/**
 * Create a NEW Descope project (one per deployment / client) and mint the OIDC
 * client secret for it via an access key. The company management key must be
 * able to manage assets across projects — see `managementKey` above.
 */
export function createDescopeProject(args: CreateDescopeProjectArgs): DescopeProjectResult {
  const provider = new descope.Provider(`${args.name}-provider`, {
    projectId: args.authProjectId,
    managementKey: args.managementKey,
  });

  const project = new descope.Project(
    args.name,
    {
      name: args.projectName,
      projectSettings: {
        approvedDomains: args.approvedDomains,
      },
      // No custom user attributes. Group-based routing was removed — isolation
      // is per Descope project (one per client), and any user who authenticates
      // via this project may use the app. So the OIDC token needs no `groups`
      // claim and no JWT template.
    },
    { provider },
  );

  const accessKey = new DescopeAccessKey(
    `${args.name}-oidc-secret`,
    {
      projectId: project.id,
      managementKey: args.managementKey,
      keyName: 'cf-access-oidc',
    },
    { dependsOn: [project] },
  );

  return {
    project,
    projectId: project.id,
    clientSecret: pulumi.secret(accessKey.cleartext),
  };
}
