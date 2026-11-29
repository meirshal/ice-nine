import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeWorkspacePath } from '../shared/path';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const MAX_BYTES = 5_000_000;

export function writeTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'Write',
    description:
      'Write a file to the workspace. Overwrites if it exists. Creates parent dirs as needed.',
    parameters: z.object({
      file_path: z.string(),
      content: z.string(),
    }),
    execute: ({ file_path, content }) =>
      safeExecute(async () => {
        const path = safeWorkspacePath(file_path);
        if (typeof path !== 'string') return path;
        if (content.length > MAX_BYTES) {
          return { error: `Content exceeds 5MB cap (${content.length} bytes)` };
        }
        await workspace.writeFile(path, content);
        return { bytes: content.length, file_path: path };
      }),
  });
}
