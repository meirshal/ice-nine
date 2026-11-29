/**
 * Neon branch lifecycle wrapper using `@pulumi/command`'s `local.Command`.
 *
 * The official `@pulumi/cloudflare` provider does NOT manage Neon resources, and we chose
 * to call the Neon REST API directly via curl rather than depend on the community
 * `kislerdm/neon` Terraform-bridged provider.
 *
 * The `create` curl POSTs to `/projects/{projectId}/branches` and the `delete` curl DELETEs
 * `/projects/{projectId}/branches/{branchId}`. The `NEON_API_KEY` env var must be set when
 * `pulumi up`/`destroy` runs.
 *
 * Outputs are derived from `stdout` via Pulumi `apply` and JSON parsing.
 */
import * as command from '@pulumi/command';
import * as pulumi from '@pulumi/pulumi';

export interface CreateNeonBranchArgs {
  /** Pulumi resource name. */
  name: string;
  /** Neon project ID (e.g. `lingering-snow-12345678`). */
  projectId: pulumi.Input<string>;
  /** Neon parent branch ID (e.g. `br-main-abc123`). */
  parentBranchId: pulumi.Input<string>;
  /** Branch name as visible in Neon, e.g. `preview-pr-42`. */
  branchName: pulumi.Input<string>;
  /** Optional ISO-8601 expiration timestamp for failsafe cleanup. */
  expiresAt?: pulumi.Input<string>;
  /**
   * Force a re-run by including a changing value here (e.g. `parentBranchId`).
   * The `Command` resource re-runs `create` whenever a value in this list changes.
   */
  triggers?: pulumi.Input<pulumi.Input<unknown>[]>;
}

export interface NeonBranchResult {
  /** The underlying Command resource (useful for `dependsOn`). */
  command: command.local.Command;
  /** Captured stdout as a Pulumi Output (JSON-encoded Neon API response). */
  rawJson: pulumi.Output<string>;
  /** The Neon branch ID (`br-...`). */
  branchId: pulumi.Output<string>;
  /** Read-write endpoint host (e.g. `ep-xxxx.us-east-2.aws.neon.tech`). */
  endpointHost: pulumi.Output<string>;
  /** Default Neon role name. */
  roleName: pulumi.Output<string>;
  /** Default Neon role password (Pulumi secret). */
  rolePassword: pulumi.Output<string>;
  /** Unpooled Postgres URL (Hyperdrive origin). Marked secret. */
  unpooledUrl: pulumi.Output<string>;
  /** PgBouncer-pooled Postgres URL (direct connections / migrations). Marked secret. */
  pooledUrl: pulumi.Output<string>;
}

/**
 * Neon project/branch names are restricted to lowercase letters, digits and
 * hyphens by our naming conventions (e.g. `ice-nine-dev`, `preview-pr-42`).
 * Assert the charset before a value is ever handed to the shell / API so a bad
 * value fails fast (and can never smuggle shell metacharacters).
 */
const NEON_NAME_RE = /^[a-z0-9-]+$/;

function assertNeonName(kind: 'branchName' | 'projectName', value: string): string {
  if (!NEON_NAME_RE.test(value)) {
    throw new Error(
      `Invalid Neon ${kind} ${JSON.stringify(value)}: must match ${NEON_NAME_RE} (lowercase letters, digits, hyphens).`,
    );
  }
  return value;
}

/**
 * Build the JSON body for the create-branch API call.
 */
function buildCreateBody(branchName: string, parentBranchId: string, expiresAt?: string): string {
  const branch: Record<string, unknown> = { name: branchName, parent_id: parentBranchId };
  if (expiresAt) branch.expires_at = expiresAt;
  return JSON.stringify({ branch, endpoints: [{ type: 'read_write' }] });
}

/**
 * Create a Neon branch + its read_write endpoint via `local.Command`.
 *
 * The `create` shell snippet:
 *  - POSTs to `/branches`
 *  - prints the full JSON response to stdout (captured by Pulumi)
 *
 * The `delete` shell snippet extracts the branch id from `$PULUMI_COMMAND_STDOUT` and
 * issues a DELETE.
 */
export function createNeonBranch(args: CreateNeonBranchArgs): NeonBranchResult {
  const body = pulumi
    .all([args.branchName, args.parentBranchId, args.expiresAt ?? ''])
    .apply(([bn, pb, ea]) => buildCreateBody(assertNeonName('branchName', bn), pb, ea || undefined));
  const projectId = pulumi.output(args.projectId);

  const cmd = new command.local.Command(
    args.name,
    {
      // POST and emit JSON. `set -euo pipefail` ensures non-zero exit on curl failure.
      // The request body and project id are passed via `environment` (below) and
      // referenced as DOUBLE-QUOTED bash variables so bash expands them without
      // re-splitting or re-parsing — no untrusted value ever sits in a
      // shell-parsed position.
      create: `set -euo pipefail; curl --fail -sS -X POST \
"https://console.neon.tech/api/v2/projects/$NEON_PROJECT_ID/branches" \
-H "Authorization: Bearer $NEON_API_KEY" \
-H "Content-Type: application/json" \
-H "Accept: application/json" \
-d "$NEON_BODY"`,
      // DELETE: parse the create stdout (PULUMI_COMMAND_STDOUT) to find the branch id.
      delete: pulumi.interpolate`set -euo pipefail; \
BRANCH_ID=$(echo "$PULUMI_COMMAND_STDOUT" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);process.stdout.write(j.branch.id);});"); \
curl --fail -sS -X DELETE \
"https://console.neon.tech/api/v2/projects/${args.projectId}/branches/$BRANCH_ID" \
-H "Authorization: Bearer $NEON_API_KEY"`,
      // Pass the (validated) request body and project id as env vars rather than
      // interpolating them into the command string. `NEON_API_KEY` stays sourced
      // from the ambient environment as before.
      environment: {
        NEON_BODY: body,
        NEON_PROJECT_ID: projectId,
      },
      triggers: args.triggers,
      // `set -o pipefail` is a bashism; the default /bin/sh is dash on Ubuntu
      // CI runners and rejects it. Pin bash explicitly.
      interpreter: ['/bin/bash', '-c'],
    },
    {},
  );

  const parsed = cmd.stdout.apply((s) => {
    if (!s) {
      return {
        branchId: '',
        endpointHost: '',
        roleName: '',
        rolePassword: '',
      };
    }
    try {
      const j = JSON.parse(s) as {
        branch: { id: string };
        endpoints?: Array<{ host?: string }>;
        roles?: Array<{ name: string; password?: string }>;
        connection_uris?: Array<{
          connection_parameters?: { role?: string; password?: string; host?: string };
        }>;
      };
      const role = j.roles?.[0];
      // Neon's branch-create response does NOT include the role password in
      // `roles[]` (the role is inherited from the parent branch); it is only
      // present in `connection_uris[0].connection_parameters`.
      const cp = j.connection_uris?.[0]?.connection_parameters;
      return {
        branchId: j.branch.id,
        endpointHost: j.endpoints?.[0]?.host ?? cp?.host ?? '',
        roleName: role?.name ?? cp?.role ?? '',
        rolePassword: role?.password ?? cp?.password ?? '',
      };
    } catch {
      return { branchId: '', endpointHost: '', roleName: '', rolePassword: '' };
    }
  });

  const branchId = parsed.apply((p) => p.branchId);
  const endpointHost = parsed.apply((p) => p.endpointHost);
  const roleName = parsed.apply((p) => p.roleName);
  const rolePassword = pulumi.secret(parsed.apply((p) => p.rolePassword));

  // Build Postgres URLs. Pooled endpoints inject `-pooler` between the endpoint id and the
  // region segment (e.g. `ep-xxx.us-east-2...` -> `ep-xxx-pooler.us-east-2...`).
  const unpooledUrl = pulumi.secret(
    pulumi.interpolate`postgres://${roleName}:${rolePassword}@${endpointHost}:5432/neondb?sslmode=require`,
  );
  const pooledUrl = pulumi.secret(
    pulumi
      .all([roleName, rolePassword, endpointHost])
      .apply(([r, p, h]) => {
        const pooledHost = h.replace(/^([^.]+)\./, '$1-pooler.');
        return `postgres://${r}:${p}@${pooledHost}:5432/neondb?sslmode=require`;
      }),
  );

  return {
    command: cmd,
    rawJson: cmd.stdout,
    branchId,
    endpointHost,
    roleName,
    rolePassword,
    unpooledUrl,
    pooledUrl,
  };
}

export interface CreateNeonProjectArgs {
  /** Pulumi resource name. */
  name: string;
  /** Neon project display name (e.g. `ice-nine-dev`). Not unique in Neon. */
  projectName: pulumi.Input<string>;
  /** Optional Neon region id (e.g. `aws-us-east-2`). Neon picks a default when omitted. */
  regionId?: pulumi.Input<string>;
  /** Optional Postgres major version (e.g. 17). Neon default when omitted. */
  pgVersion?: pulumi.Input<number>;
  /**
   * Whether to `protect` the Pulumi resource. Defaults to TRUE: the project
   * is the entire database — every branch, all data — so `pulumi destroy`
   * must not remove it without an explicit `pulumi state unprotect` first.
   */
  protect?: boolean;
}

export interface NeonProjectResult {
  /** The underlying Command resource (useful for `dependsOn`). */
  command: command.local.Command;
  /** Captured stdout as a Pulumi Output (JSON-encoded Neon API response). */
  rawJson: pulumi.Output<string>;
  /** The Neon project ID (e.g. `withered-night-08604949`). */
  projectId: pulumi.Output<string>;
  /** The project's default (main) branch ID (`br-...`). */
  mainBranchId: pulumi.Output<string>;
  /** Read-write endpoint host of the main branch. */
  endpointHost: pulumi.Output<string>;
  /** Default Neon role name. */
  roleName: pulumi.Output<string>;
  /** Default Neon role password (Pulumi secret). */
  rolePassword: pulumi.Output<string>;
  /** Unpooled Postgres URL of the main branch (Hyperdrive origin). Secret. */
  unpooledUrl: pulumi.Output<string>;
  /** PgBouncer-pooled Postgres URL of the main branch (migrations). Secret. */
  pooledUrl: pulumi.Output<string>;
}

/**
 * Create a whole Neon PROJECT via `local.Command` (same curl pattern as
 * `createNeonBranch`; still no bridged-provider dependency).
 *
 * The create response bundles everything needed in one payload: the project,
 * its default branch, the read-write endpoint, and the default role with its
 * password — no follow-up API calls required.
 *
 * SAFETY: the resource is `protect: true` by default. Deleting a Neon project
 * deletes every branch and all data in it; `pulumi destroy` on a protected
 * resource fails until you run `pulumi state unprotect` deliberately.
 */
export function createNeonProject(args: CreateNeonProjectArgs): NeonProjectResult {
  const body = pulumi
    .all([args.projectName, args.regionId ?? '', args.pgVersion ?? 0])
    .apply(([name, region, pg]) => {
      const project: Record<string, unknown> = { name: assertNeonName('projectName', name) };
      if (region) project.region_id = region;
      if (pg) project.pg_version = pg;
      return JSON.stringify({ project });
    });

  const cmd = new command.local.Command(
    args.name,
    {
      // The request body is passed via `environment` (below) and referenced as a
      // DOUBLE-QUOTED bash variable so bash expands it without re-splitting or
      // re-parsing — no untrusted value sits in a shell-parsed position.
      create: `set -euo pipefail; curl --fail -sS -X POST \
"https://console.neon.tech/api/v2/projects" \
-H "Authorization: Bearer $NEON_API_KEY" \
-H "Content-Type: application/json" \
-H "Accept: application/json" \
-d "$NEON_BODY"`,
      delete: pulumi.interpolate`set -euo pipefail; \
PROJECT_ID=$(echo "$PULUMI_COMMAND_STDOUT" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const j=JSON.parse(d);process.stdout.write(j.project.id);});"); \
curl --fail -sS -X DELETE \
"https://console.neon.tech/api/v2/projects/$PROJECT_ID" \
-H "Authorization: Bearer $NEON_API_KEY"`,
      // Pass the (validated) request body as an env var rather than interpolating
      // it into the command string. `NEON_API_KEY` stays ambient as before.
      environment: {
        NEON_BODY: body,
      },
      // See branch command above: pin bash (dash rejects `-o pipefail`).
      interpreter: ['/bin/bash', '-c'],
    },
    { protect: args.protect ?? true },
  );

  const parsed = cmd.stdout.apply((s) => {
    if (!s) {
      return { projectId: '', mainBranchId: '', endpointHost: '', roleName: '', rolePassword: '' };
    }
    try {
      const j = JSON.parse(s) as {
        project: { id: string };
        branch: { id: string };
        endpoints?: Array<{ host?: string }>;
        roles?: Array<{ name: string; password?: string; protected?: boolean }>;
      };
      // Skip Neon-internal protected roles (e.g. web_access); the default
      // owner role carries the password.
      const role = j.roles?.find((r) => !r.protected && r.password) ?? j.roles?.[0];
      return {
        projectId: j.project.id,
        mainBranchId: j.branch.id,
        endpointHost: j.endpoints?.[0]?.host ?? '',
        roleName: role?.name ?? '',
        rolePassword: role?.password ?? '',
      };
    } catch {
      return { projectId: '', mainBranchId: '', endpointHost: '', roleName: '', rolePassword: '' };
    }
  });

  const projectId = parsed.apply((p) => p.projectId);
  const mainBranchId = parsed.apply((p) => p.mainBranchId);
  const endpointHost = parsed.apply((p) => p.endpointHost);
  const roleName = parsed.apply((p) => p.roleName);
  const rolePassword = pulumi.secret(parsed.apply((p) => p.rolePassword));

  const unpooledUrl = pulumi.secret(
    pulumi.interpolate`postgres://${roleName}:${rolePassword}@${endpointHost}:5432/neondb?sslmode=require`,
  );
  const pooledUrl = pulumi.secret(
    pulumi.all([roleName, rolePassword, endpointHost]).apply(([r, p, h]) => {
      const pooledHost = h.replace(/^([^.]+)\./, '$1-pooler.');
      return `postgres://${r}:${p}@${pooledHost}:5432/neondb?sslmode=require`;
    }),
  );

  return {
    command: cmd,
    rawJson: cmd.stdout,
    projectId,
    mainBranchId,
    endpointHost,
    roleName,
    rolePassword,
    unpooledUrl,
    pooledUrl,
  };
}
