/**
 * Neon branch helper CLI — used by GitHub Actions to manage per-PR preview
 * branches against a single Neon project.
 *
 * Usage:
 *   neon-branch create   --pr <N> [--parent <branchId>]
 *   neon-branch delete   --pr <N>
 *   neon-branch get-url  --pr <N>
 *
 * Required env:
 *   NEON_API_KEY     — personal/management API key
 *   NEON_PROJECT_ID  — project that owns the preview branches
 *
 * Naming convention: `preview-pr-${N}`. Output of `get-url` is the pooled
 * connection string with `?sslmode=require` appended, suitable for use as
 * `DATABASE_URL` in CI migration steps. For runtime (Workers + Hyperdrive),
 * a separate non-pooled URL is wired into Hyperdrive by Pulumi — this CLI is
 * only responsible for the migration-time URL.
 *
 * Neon API reference: https://api.neon.tech/api-spec
 */

interface CliArgs {
  command: 'create' | 'delete' | 'get-url';
  pr: string;
  parent?: string;
}

const NEON_API_BASE = 'https://console.neon.tech/api/v2';

function parseArgs(argv: string[]): CliArgs {
  const [command, ...rest] = argv;
  if (command !== 'create' && command !== 'delete' && command !== 'get-url') {
    fail(
      `Unknown command: ${command ?? '(none)'}. Expected: create | delete | get-url`,
    );
  }

  const flags: Record<string, string> = {};
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i];
    const value = rest[i + 1];
    if (!key || !key.startsWith('--') || value === undefined) {
      fail(`Malformed flags near "${key ?? ''}"`);
    }
    flags[key.slice(2)] = value;
  }

  if (!flags.pr) fail('--pr <N> is required');

  return {
    command: command as CliArgs['command'],
    pr: flags.pr,
    parent: flags.parent,
  };
}

function getEnv(): { apiKey: string; projectId: string } {
  const apiKey = process.env.NEON_API_KEY;
  const projectId = process.env.NEON_PROJECT_ID;
  if (!apiKey) fail('NEON_API_KEY env var is required');
  if (!projectId) fail('NEON_PROJECT_ID env var is required');
  return { apiKey: apiKey!, projectId: projectId! };
}

function branchName(pr: string): string {
  return `preview-pr-${pr}`;
}

async function neonRequest<T>(
  path: string,
  apiKey: string,
  init: RequestInit = {},
): Promise<T> {
  const res = await fetch(`${NEON_API_BASE}${path}`, {
    ...init,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    fail(
      `Neon API ${init.method ?? 'GET'} ${path} failed: ${res.status} ${res.statusText} — ${text}`,
    );
  }
  return text ? (JSON.parse(text) as T) : ({} as T);
}

interface NeonBranch {
  id: string;
  name: string;
  project_id: string;
}

interface NeonEndpoint {
  id: string;
  branch_id: string;
  host: string;
  type: 'read_write' | 'read_only';
  pooler_enabled?: boolean;
}

interface NeonRole {
  name: string;
  password?: string;
}

interface NeonDatabase {
  name: string;
}

interface BranchListResponse {
  branches: NeonBranch[];
}

interface BranchCreateResponse {
  branch: NeonBranch;
  endpoints?: NeonEndpoint[];
}

interface EndpointListResponse {
  endpoints: NeonEndpoint[];
}

interface RolePasswordResponse {
  password: string;
}

interface RoleListResponse {
  roles: NeonRole[];
}

interface DatabaseListResponse {
  databases: NeonDatabase[];
}

async function findBranchByName(
  projectId: string,
  apiKey: string,
  name: string,
): Promise<NeonBranch | undefined> {
  const data = await neonRequest<BranchListResponse>(
    `/projects/${projectId}/branches`,
    apiKey,
  );
  return data.branches.find((b) => b.name === name);
}

async function buildConnectionString(
  projectId: string,
  apiKey: string,
  branch: NeonBranch,
): Promise<string> {
  // Find a read_write endpoint for the branch (create one if needed).
  const endpointsRes = await neonRequest<EndpointListResponse>(
    `/projects/${projectId}/branches/${branch.id}/endpoints`,
    apiKey,
  );
  let endpoint = endpointsRes.endpoints.find((e) => e.type === 'read_write');
  if (!endpoint) {
    const created = await neonRequest<{ endpoint: NeonEndpoint }>(
      `/projects/${projectId}/endpoints`,
      apiKey,
      {
        method: 'POST',
        body: JSON.stringify({
          endpoint: { branch_id: branch.id, type: 'read_write' },
        }),
      },
    );
    endpoint = created.endpoint;
  }

  // Pick the first role + database on the branch.
  const rolesRes = await neonRequest<RoleListResponse>(
    `/projects/${projectId}/branches/${branch.id}/roles`,
    apiKey,
  );
  const role = rolesRes.roles[0];
  if (!role) fail(`No roles found on branch ${branch.name}`);

  const dbsRes = await neonRequest<DatabaseListResponse>(
    `/projects/${projectId}/branches/${branch.id}/databases`,
    apiKey,
  );
  const db = dbsRes.databases[0];
  if (!db) fail(`No databases found on branch ${branch.name}`);

  // Reveal the role password (Neon requires an explicit reveal call).
  const pwRes = await neonRequest<RolePasswordResponse>(
    `/projects/${projectId}/branches/${branch.id}/roles/${encodeURIComponent(role!.name)}/reveal_password`,
    apiKey,
  );

  const host = endpoint!.host;
  return `postgresql://${encodeURIComponent(role!.name)}:${encodeURIComponent(pwRes.password)}@${host}/${encodeURIComponent(db!.name)}?sslmode=require`;
}

async function cmdCreate(args: CliArgs): Promise<void> {
  const { apiKey, projectId } = getEnv();
  const name = branchName(args.pr);

  const existing = await findBranchByName(projectId, apiKey, name);
  let branch: NeonBranch;
  if (existing) {
    log('Neon branch already exists, reusing', { name, id: existing.id });
    branch = existing;
  } else {
    const body: Record<string, unknown> = {
      branch: { name },
      endpoints: [{ type: 'read_write' }],
    };
    if (args.parent) (body.branch as Record<string, unknown>).parent_id = args.parent;
    const created = await neonRequest<BranchCreateResponse>(
      `/projects/${projectId}/branches`,
      apiKey,
      { method: 'POST', body: JSON.stringify(body) },
    );
    branch = created.branch;
    log('Created Neon branch', { name, id: branch.id });
  }

  const url = await buildConnectionString(projectId, apiKey, branch);
  // Print only the URL to stdout for easy capture (e.g. `URL=$(neon-branch get-url --pr 42)`).
  process.stdout.write(url + '\n');
}

async function cmdDelete(args: CliArgs): Promise<void> {
  const { apiKey, projectId } = getEnv();
  const name = branchName(args.pr);
  const existing = await findBranchByName(projectId, apiKey, name);
  if (!existing) {
    log('Neon branch not found, nothing to delete', { name });
    return;
  }
  await neonRequest<unknown>(
    `/projects/${projectId}/branches/${existing.id}`,
    apiKey,
    { method: 'DELETE' },
  );
  log('Deleted Neon branch', { name, id: existing.id });
}

async function cmdGetUrl(args: CliArgs): Promise<void> {
  const { apiKey, projectId } = getEnv();
  const name = branchName(args.pr);
  const branch = await findBranchByName(projectId, apiKey, name);
  if (!branch) fail(`Neon branch not found: ${name}`);
  const url = await buildConnectionString(projectId, apiKey, branch!);
  process.stdout.write(url + '\n');
}

function log(message: string, meta?: Record<string, unknown>): void {
  // Structured logging to stderr so stdout stays clean for piping.
  process.stderr.write(JSON.stringify({ message, meta: meta ?? {} }) + '\n');
}

function fail(message: string): never {
  process.stderr.write(JSON.stringify({ message, meta: {} }) + '\n');
  process.exit(1);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  switch (args.command) {
    case 'create':
      await cmdCreate(args);
      break;
    case 'delete':
      await cmdDelete(args);
      break;
    case 'get-url':
      await cmdGetUrl(args);
      break;
  }
}

main().catch((err) => {
  fail(`neon-branch failed: ${err instanceof Error ? err.message : String(err)}`);
});
