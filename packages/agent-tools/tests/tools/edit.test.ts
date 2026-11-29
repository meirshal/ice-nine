import { describe, it, expect } from 'vitest';
import { editTool } from '../../src/tools/edit';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof editTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('editTool', () => {
  it('replaces a unique occurrence', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/file.txt', 'hello world');
    const result = await call(editTool(asWorkspace(ws)), { file_path: '/file.txt', old_string: 'world', new_string: 'ice-nine' });
    expect(result).toEqual({ replacements: 1 });
    expect(await ws.readFile('/file.txt')).toBe('hello ice-nine');
  });

  it('returns error when old_string appears multiple times without replace_all', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/file.txt', 'a a a');
    const result = await call(editTool(asWorkspace(ws)), { file_path: '/file.txt', old_string: 'a', new_string: 'b' });
    expect(result).toEqual({ error: expect.stringContaining('appears 3 times') });
  });

  it('replaces all when replace_all is true', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/file.txt', 'a a a');
    const result = await call(editTool(asWorkspace(ws)), { file_path: '/file.txt', old_string: 'a', new_string: 'b', replace_all: true });
    expect(result).toEqual({ replacements: 3 });
    expect(await ws.readFile('/file.txt')).toBe('b b b');
  });

  it('returns error when old_string is not found', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/file.txt', 'hello');
    const result = await call(editTool(asWorkspace(ws)), { file_path: '/file.txt', old_string: 'goodbye', new_string: 'x' });
    expect(result).toEqual({ error: expect.stringContaining('not found') });
  });

  it('returns error when file does not exist', async () => {
    const ws = new MockWorkspace();
    const result = await call(editTool(asWorkspace(ws)), { file_path: '/missing.txt', old_string: 'a', new_string: 'b' });
    expect(result).toEqual({ error: expect.stringContaining('does not exist') });
  });
});
