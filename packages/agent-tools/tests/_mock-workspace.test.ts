import { describe, it, expect } from 'vitest';
import { MockWorkspace } from './_mock-workspace';

describe('MockWorkspace (regression tests for Task 2 review fixes)', () => {
  describe('glob', () => {
    it('matches root-level files with **/* patterns', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/a.md', '');
      await ws.writeFile('/sub/b.md', '');
      const result = await ws.glob('**/*.md');
      expect(result.sort()).toEqual(['/a.md', '/sub/b.md']);
    });

    it('matches with bare ** pattern', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/a.ts', '');
      await ws.writeFile('/sub/b.ts', '');
      const result = await ws.glob('**');
      expect(result.sort()).toEqual(['/a.ts', '/sub/b.ts']);
    });

    it('single-star pattern still respects directory boundaries', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/a.ts', '');
      await ws.writeFile('/sub/b.ts', '');
      const result = await ws.glob('/*.ts');
      expect(result).toEqual(['/a.ts']);
    });
  });

  describe('exists', () => {
    it('returns true for a directory queried with a trailing slash', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/sub/a.ts', 'x');
      expect(await ws.exists('/sub/')).toBe(true);
      expect(await ws.exists('/sub')).toBe(true);
    });

    it('returns false for a non-existent directory queried with a trailing slash', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/a.ts', 'x');
      expect(await ws.exists('/missing/')).toBe(false);
    });

    it('returns true for an existing file', async () => {
      const ws = new MockWorkspace();
      await ws.writeFile('/notes.md', 'x');
      expect(await ws.exists('/notes.md')).toBe(true);
    });
  });
});
