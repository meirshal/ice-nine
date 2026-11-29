import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeWorkspacePath } from '../shared/path';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const MAX_BYTES = 1_000_000;
const DEFAULT_LIMIT = 2000;

export function readTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'Read',
    description:
      'Read a file from the workspace. Returns content + total_lines. Use offset/limit to read a slice (default 2000 lines, 0 = first line).',
    parameters: z.object({
      file_path: z.string(),
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).optional(),
    }),
    execute: ({ file_path, offset, limit }) =>
      safeExecute(async () => {
        const path = safeWorkspacePath(file_path);
        if (typeof path !== 'string') return path;
        const content = await workspace.readFile(path);
        if (content === null) return { error: `${path} does not exist` };
        if (content.length > MAX_BYTES) {
          const truncated = content.slice(0, MAX_BYTES);
          return { content: truncated, total_lines: truncated.split('\n').length, truncated: true };
        }
        const allLines = content.split('\n');
        const start = offset ?? 0;
        const end = start + (limit ?? DEFAULT_LIMIT);
        const slice = allLines.slice(start, end).join('\n');
        return { content: slice, total_lines: allLines.length, truncated: false };
      }),
  });
}
