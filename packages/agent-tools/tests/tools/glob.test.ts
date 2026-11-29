import { describe, it, expect } from 'vitest';
import { globTool } from '../../src/tools/glob';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof globTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('globTool', () => {
  it('returns matching paths', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.md', '');
    await ws.writeFile('/sub/b.md', '');
    await ws.writeFile('/c.txt', '');
    const result = await call(globTool(asWorkspace(ws)), { pattern: '**/*.md' });
    expect(result).toEqual({ paths: ['/a.md', '/sub/b.md'] });
  });

  it('returns empty array when nothing matches', async () => {
    const ws = new MockWorkspace();
    const result = await call(globTool(asWorkspace(ws)), { pattern: '**/*.md' });
    expect(result).toEqual({ paths: [] });
  });

  it('normalizes FileInfo[] returns from real Workspace.glob to string paths', async () => {
    const fakeWorkspace = {
      async glob() {
        return [
          { path: '/a.md', type: 'file', size: 0, mtime: Date.now() },
          { path: '/sub/b.md', type: 'file', size: 0, mtime: Date.now() },
        ];
      },
    };
    const tool = globTool(fakeWorkspace as unknown as Parameters<typeof globTool>[0]);
    const raw = await tool.execute!({ pattern: '**/*.md' }, undefined as never);
    const result = JSON.parse(raw);
    expect(result).toEqual({ paths: ['/a.md', '/sub/b.md'] });
  });
});
