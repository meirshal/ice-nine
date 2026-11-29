import { describe, it, expect } from 'vitest';
import { todoWriteTool } from '../../src/tools/todo-write';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof todoWriteTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('todoWriteTool', () => {
  it('writes the todos snapshot to /.todos.json', async () => {
    const ws = new MockWorkspace();
    const result = await call(todoWriteTool(asWorkspace(ws)), {
      todos: [
        { content: 'Run tests', status: 'pending', activeForm: 'Running tests' },
        { content: 'Ship', status: 'in_progress', activeForm: 'Shipping' },
      ],
    });
    expect(result).toEqual({ ok: true });
    const raw = await ws.readFile('/.todos.json');
    expect(raw).not.toBeNull();
    const parsed = JSON.parse(raw!);
    expect(parsed.todos).toHaveLength(2);
    expect(parsed.updatedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('replaces the previous snapshot', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/.todos.json', '{"todos":[{"content":"old","status":"pending","activeForm":"old-ing"}]}');
    await call(todoWriteTool(asWorkspace(ws)), {
      todos: [{ content: 'new', status: 'completed', activeForm: 'new-ing' }],
    });
    const parsed = JSON.parse((await ws.readFile('/.todos.json'))!);
    expect(parsed.todos).toEqual([{ content: 'new', status: 'completed', activeForm: 'new-ing' }]);
  });
});
