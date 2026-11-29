/**
 * Replay workspace isolation. The `@cloudflare/shell`
 * import is deliberately ISOLATED to this file — nothing else in
 * `feedback-runtime` touches `Workspace` directly, so a caller that never
 * needs workspace replay (e.g. pure-scoring tests) never pulls it in.
 *
 * `namespace` isolates a `Workspace`'s tables inside the same SQLite storage
 * (`@cloudflare/shell`'s `WorkspaceOptions.namespace`), so the eval-run
 * workflow DO can host N isolated per-item workspaces without cross-item
 * contamination — construct via `sanitizeNamespace([evalRunId, itemId])`
 * below (namespaces must start with a letter and contain only
 * alphanumerics/underscores; `evalRunId`/`itemId` are UUIDs with hyphens,
 * so they can't be used raw).
 */
import { Workspace, type WorkspaceOptions } from '@cloudflare/shell';
import type { WorkspaceSeed } from '@ice-nine/feedback';

export interface MakeReplayWorkspaceOptions {
  sql: WorkspaceOptions['sql'];
  namespace: string;
  seed: WorkspaceSeed;
}

export interface ReplayWorkspaceHandle {
  workspace: Workspace;
  /** Removes every file the seed wrote, so the namespace leaves no residue
   * behind for a subsequent item/run that might reuse storage. */
  teardown(): Promise<void>;
}

/**
 * Constructs a fresh, namespaced `Workspace` and writes `seed.files` into
 * it (`{ text }` files via `writeFile`, `{ base64 }` files decoded and
 * written via `writeFileBytes`). Returns the workspace plus a `teardown()`
 * that `rm -rf`s the root — call it once the replay session is done with
 * the workspace (namespace isolation also makes a skipped teardown
 * non-contaminating for OTHER items, per the design, but skipping it still
 * leaks storage for THIS namespace).
 */
export async function makeReplayWorkspace(options: MakeReplayWorkspaceOptions): Promise<ReplayWorkspaceHandle> {
  const workspace = new Workspace({ sql: options.sql, namespace: options.namespace });

  for (const [path, file] of Object.entries(options.seed.files)) {
    const absPath = path.startsWith('/') ? path : `/${path}`;
    if ('text' in file) {
      await workspace.writeFile(absPath, file.text);
    } else {
      await workspace.writeFileBytes(absPath, base64ToBytes(file.base64));
    }
  }

  return {
    workspace,
    async teardown() {
      await workspace.rm('/', { recursive: true, force: true });
    },
  };
}

/**
 * `@cloudflare/shell`'s `Workspace` requires `namespace` to start with a
 * letter and contain only alphanumerics/underscores. Replay namespaces are
 * built from `evalRunId`/`itemId` UUIDs (hyphens) — join `parts` with `_`,
 * prefixed by `replay_`, and replace every character outside
 * `[A-Za-z0-9_]` with `_`. The `replay_` prefix also guards against a
 * leading digit (UUIDs can start with one), since the prefix itself always
 * starts with a letter.
 */
export function sanitizeNamespace(parts: string[]): string {
  const joined = `replay_${parts.join('_')}`;
  return joined.replace(/[^A-Za-z0-9_]/g, '_');
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
