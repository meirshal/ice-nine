import type { Workspace } from '@cloudflare/shell';
import { readTool } from './tools/read';
import { writeTool } from './tools/write';
import { editTool } from './tools/edit';
import { globTool } from './tools/glob';
import { grepTool } from './tools/grep';
import { lsTool } from './tools/ls';
import { todoWriteTool } from './tools/todo-write';

/**
 * Returns the basic tool bundle every Flue agent should opt into.
 *
 * Spread into the agent factory's `tools:` field:
 *
 *   tools: { ...basicTools(workspace) }
 */
export function basicTools(workspace: Workspace) {
  return {
    Read: readTool(workspace),
    Write: writeTool(workspace),
    Edit: editTool(workspace),
    Glob: globTool(workspace),
    Grep: grepTool(workspace),
    LS: lsTool(workspace),
    TodoWrite: todoWriteTool(workspace),
  };
}
