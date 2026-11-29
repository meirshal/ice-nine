import { describe, it, expect } from 'vitest';
import { lsTool } from '../../src/tools/ls';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof lsTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('lsTool', () => {
  it('lists files and subdirectories at a path', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/notes.md', 'x');
    await ws.writeFile('/sub/a.ts', 'x');
    await ws.writeFile('/sub/b.ts', 'x');
    const result = await call(lsTool(asWorkspace(ws)), { path: '/' });
    expect(result).toEqual({
      entries: [
        { name: 'notes.md', type: 'file' },
        { name: 'sub', type: 'dir' },
      ],
    });
  });

  it('honors the ignore patterns', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/keep.md', 'x');
    await ws.writeFile('/.todos.json', 'x');
    const result = await call(lsTool(asWorkspace(ws)), { path: '/', ignore: ['.todos.json'] });
    expect(result).toEqual({ entries: [{ name: 'keep.md', type: 'file' }] });
  });
});
