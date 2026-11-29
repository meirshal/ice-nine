import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeWorkspacePath } from '../shared/path';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

export function editTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'Edit',
    description:
      'Exact-string replace in a workspace file. Errors if old_string is missing or non-unique (set replace_all to replace every occurrence).',
    parameters: z.object({
      file_path: z.string(),
      old_string: z.string(),
      new_string: z.string(),
      replace_all: z.boolean().optional(),
    }),
    execute: ({ file_path, old_string, new_string, replace_all }) =>
      safeExecute(async () => {
        const path = safeWorkspacePath(file_path);
        if (typeof path !== 'string') return path;
        const content = await workspace.readFile(path);
        if (content === null) return { error: `${path} does not exist` };
        if (old_string === '') return { error: 'old_string is empty' };
        const occurrences = content.split(old_string).length - 1;
        if (occurrences === 0) return { error: `String to replace not found in ${path}` };
        if (occurrences > 1 && !replace_all) {
          return {
            error: `String to replace appears ${occurrences} times in ${path} — use replace_all: true or include more surrounding context`,
          };
        }
        const next = replace_all
          ? content.split(old_string).join(new_string)
          : content.replace(old_string, new_string);
        await workspace.writeFile(path, next);
        return { replacements: replace_all ? occurrences : 1 };
      }),
  });
}
