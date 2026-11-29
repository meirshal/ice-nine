import { describe, it, expect } from 'vitest';
import { grepTool } from '../../src/tools/grep';
import { MockWorkspace, asWorkspace } from '../_mock-workspace';

async function call(tool: ReturnType<typeof grepTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('grepTool', () => {
  it('returns files_with_matches by default', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.ts', 'const x = 1;\nexport const y = 2;');
    await ws.writeFile('/b.ts', 'no matches here');
    const result = await call(grepTool(asWorkspace(ws)), { pattern: 'export' });
    expect(result).toEqual({ files: ['/a.ts'] });
  });

  it('returns content mode matches with line numbers', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.ts', 'line one\nfoo bar\nline three');
    const result = await call(grepTool(asWorkspace(ws)), { pattern: 'foo', output_mode: 'content', '-n': true });
    expect(result).toEqual({
      matches: [{ file: '/a.ts', line: 2, text: 'foo bar' }],
    });
  });

  it('returns count mode', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.ts', 'x\nx\nx');
    const result = await call(grepTool(asWorkspace(ws)), { pattern: 'x', output_mode: 'count' });
    expect(result).toEqual({ counts: { '/a.ts': 3 } });
  });

  it('honors case-insensitive flag', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.ts', 'HELLO');
    const result = await call(grepTool(asWorkspace(ws)), { pattern: 'hello', '-i': true });
    expect(result).toEqual({ files: ['/a.ts'] });
  });

  it('honors glob pre-filter', async () => {
    const ws = new MockWorkspace();
    await ws.writeFile('/a.ts', 'foo');
    await ws.writeFile('/a.md', 'foo');
    const result = await call(grepTool(asWorkspace(ws)), { pattern: 'foo', glob: '**/*.ts' });
    expect(result).toEqual({ files: ['/a.ts'] });
  });
});
