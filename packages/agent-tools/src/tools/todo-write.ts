import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const TODOS_PATH = '/.todos.json';

const todoItem = z.object({
  content: z.string(),
  status: z.enum(['pending', 'in_progress', 'completed']),
  activeForm: z.string(),
});

export function todoWriteTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'TodoWrite',
    description:
      'Replace the current todo list snapshot in the workspace. The full list is overwritten every call (no merge).',
    parameters: z.object({
      todos: z.array(todoItem),
    }),
    execute: ({ todos }) =>
      safeExecute(async () => {
        const payload = JSON.stringify({ todos, updatedAt: new Date().toISOString() }, null, 2);
        await workspace.writeFile(TODOS_PATH, payload);
        return { ok: true as const };
      }),
  });
}
