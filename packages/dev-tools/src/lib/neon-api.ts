/**
 * Neon control-plane API client.
 *
 * Talks to https://console.neon.tech/api/v2 directly so we don't depend on
 * the Neon CLI binary in CI. Requires NEON_API_KEY in the environment.
 *
 * Endpoints used:
 *   POST   /projects/{project_id}/branches              create
 *   DELETE /projects/{project_id}/branches/{branch_id}  delete
 *   GET    /projects/{project_id}/branches              list
 */
import type { NeonBranch } from '../types.js';

const NEON_API_BASE = 'https://console.neon.tech/api/v2';

export interface CreateBranchInput {
  projectId: string;
  name: string;
  parent?: string;
}

interface NeonBranchApi {
  id: string;
  name: string;
}

interface NeonEndpointApi {
  host: string;
}

interface NeonConnectionUriApi {
  connection_uri: string;
}

interface CreateBranchResponse {
  branch: NeonBranchApi;
  endpoints?: NeonEndpointApi[];
  connection_uris?: NeonConnectionUriApi[];
}

function authHeaders(): Record<string, string> {
  const key = process.env.NEON_API_KEY;
  if (!key) {
    throw new Error('NEON_API_KEY is not set');
  }
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
}

export async function createBranch(input: CreateBranchInput): Promise<NeonBranch> {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(input.projectId)}/branches`;
  const body = {
    branch: { name: input.name, parent_id: input.parent },
    endpoints: [{ type: 'read_write' }],
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    throw new Error(`Neon createBranch failed: ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as CreateBranchResponse;
  return {
    id: json.branch.id,
    name: json.branch.name,
    host: json.endpoints?.[0]?.host,
    connectionUri: json.connection_uris?.[0]?.connection_uri,
  };
}

export async function deleteBranch(projectId: string, branchId: string): Promise<void> {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`;
  const res = await fetch(url, { method: 'DELETE', headers: authHeaders() });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Neon deleteBranch failed: ${res.status} ${await res.text()}`);
  }
}

export async function findBranchByName(projectId: string, name: string): Promise<NeonBranch | null> {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(projectId)}/branches`;
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`Neon list branches failed: ${res.status} ${await res.text()}`);
  }
  const json = (await res.json()) as { branches: NeonBranchApi[] };
  const found = json.branches.find((b) => b.name === name);
  return found ? { id: found.id, name: found.name } : null;
}
