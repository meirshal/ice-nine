import { describe, it, expect } from 'vitest';
import { writeTool } from '../../src/tools/write';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof writeTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('writeTool', () => {
  it('writes a file and returns bytes + file_path', async () => {
    const ws = new MockWorkspace();
    const result = await call(writeTool(asWorkspace(ws)), { file_path: '/notes.txt', content: 'hello' });
    expect(result).toEqual({ bytes: 5, file_path: '/notes.txt' });
    expect(await ws.readFile('/notes.txt')).toBe('hello');
  });

  it('rejects path traversal', async () => {
    const ws = new MockWorkspace();
    const result = await call(writeTool(asWorkspace(ws)), { file_path: '../escape.txt', content: 'x' });
    expect(result).toEqual({ error: expect.stringContaining('escapes workspace root') });
  });

  it('rejects content larger than 5MB', async () => {
    const ws = new MockWorkspace();
    const huge = 'x'.repeat(5_000_001);
    const result = await call(writeTool(asWorkspace(ws)), { file_path: '/huge.txt', content: huge });
    expect(result).toEqual({ error: expect.stringContaining('exceeds 5MB') });
  });
});
