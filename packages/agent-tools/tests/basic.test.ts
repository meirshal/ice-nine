import { describe, it, expect } from 'vitest';
import { basicTools } from '../src/basic';
import { MockWorkspace, asWorkspace } from './_mock-workspace';

describe('basicTools(workspace)', () => {
  it('returns a map keyed by Claude-Code tool names', () => {
    const ws = asWorkspace(new MockWorkspace());
    const tools = basicTools(ws);
    expect(Object.keys(tools).sort()).toEqual(
      ['Edit', 'Glob', 'Grep', 'LS', 'Read', 'TodoWrite', 'Write'].sort(),
    );
  });

  it('each entry is a Flue ToolDefinition with name + execute', () => {
    const ws = asWorkspace(new MockWorkspace());
    for (const t of Object.values(basicTools(ws))) {
      expect(typeof t).toBe('object');
      expect(typeof (t as { execute?: unknown }).execute).toBe('function');
    }
  });
});
