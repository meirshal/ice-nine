import { describe, it, expect } from 'vitest';
import { readTool } from '../../src/tools/read';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof readTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('readTool', () => {
  it('reads a file and returns content + total_lines', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/notes.txt', 'line 1\nline 2\nline 3');
    const result = await call(readTool(asWorkspace(ws)), { file_path: '/notes.txt' });
    expect(result).toEqual({
      content: 'line 1\nline 2\nline 3',
      total_lines: 3,
      truncated: false,
    });
  });

  it('returns { error } when the file does not exist', async () => {
    const ws = new MockWorkspace();
    const result = await call(readTool(asWorkspace(ws)), { file_path: '/missing.txt' });
    expect(result).toEqual({ error: expect.stringContaining('does not exist') });
  });

  it('slices by offset + limit (line-based)', async () => {
    const ws = new MockWorkspace();
    const lines = Array.from({ length: 10 }, (_, i) => `line ${i}`).join('\n');
    await ws.writeFile('/big.txt', lines);
    const result = await call(readTool(asWorkspace(ws)), { file_path: '/big.txt', offset: 3, limit: 2 });
    expect(result).toEqual({
      content: 'line 3\nline 4',
      total_lines: 10,
      truncated: false,
    });
  });

  it('rejects path traversal', async () => {
    const ws = new MockWorkspace();
    const result = await call(readTool(asWorkspace(ws)), { file_path: '../etc/passwd' });
    expect(result).toEqual({ error: expect.stringContaining('escapes workspace root') });
  });
});
