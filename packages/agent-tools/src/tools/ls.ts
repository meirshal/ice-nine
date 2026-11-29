import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeWorkspacePath } from '../shared/path';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

/** Normalize Workspace.glob's FileInfo[] (real) or string[] (mock) to string[]. */
function asPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (typeof entry === 'string' ? entry : (entry as { path: string }).path));
}

export function lsTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'LS',
    description:
      'List the contents of a workspace directory (default: workspace root). Use `ignore` to skip names matching glob patterns.',
    parameters: z.object({
      path: z.string().optional(),
      ignore: z.array(z.string()).optional(),
    }),
    execute: ({ path, ignore }) =>
      safeExecute(async () => {
        const base = path ?? '/';
        const safe = safeWorkspacePath(base);
        if (typeof safe !== 'string') return safe;

        // Use the workspace's readdir if available; fall back to glob otherwise.
        const ws = workspace as Workspace & { readdir?: (p: string) => Promise<string[]> };
        let names: string[];
        if (typeof ws.readdir === 'function') {
          names = await ws.readdir(safe);
        } else {
          const raw = await workspace.glob(`${safe.replace(/\/$/, '')}/*`);
          const all = asPaths(raw);
          names = all.map((p) => p.slice(safe.length === 1 ? 1 : safe.length + 1));
        }

        const ignored = (name: string) => {
          if (!ignore) return false;
          return ignore.some((pat: string) => {
            const re = new RegExp(
              '^' + pat.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$',
            );
            return re.test(name);
          });
        };

        const entries: Array<{ name: string; type: 'file' | 'dir' }> = [];
        for (const name of names) {
          if (ignored(name)) continue;
          const full = safe.endsWith('/') ? `${safe}${name}` : `${safe}/${name}`;
          const isFileViaRead = (await workspace.readFile(full)) !== null;
          const isDir = isFileViaRead ? false : await ws.exists(full + '/').catch(() => false);
          entries.push({ name, type: isFileViaRead ? 'file' : isDir ? 'dir' : 'file' });
        }
        return { entries };
      }),
  });
}
