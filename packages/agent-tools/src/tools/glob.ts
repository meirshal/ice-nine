import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

/** Normalize Workspace.glob's FileInfo[] (real) or string[] (mock) to string[]. */
function asPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((entry) => (typeof entry === 'string' ? entry : (entry as { path: string }).path));
}

export function globTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'Glob',
    description:
      'Find files in the workspace matching a glob pattern (e.g. "**/*.md" or "src/*.ts"). Returns sorted paths.',
    parameters: z.object({
      pattern: z.string(),
      path: z.string().optional(),
    }),
    execute: ({ pattern, path }) =>
      safeExecute(async () => {
        const effective = path ? `${path.replace(/\/$/, '')}/${pattern}` : pattern;
        const raw = await workspace.glob(effective);
        return { paths: asPaths(raw) };
      }),
  });
}
