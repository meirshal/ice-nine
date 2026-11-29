import { describe, it, expect } from 'vitest';
import { safeWorkspacePath } from '../../src/shared/path';

describe('safeWorkspacePath', () => {
  it('returns the canonical workspace path on a clean input', () => {
    expect(safeWorkspacePath('foo/bar.txt')).toBe('/foo/bar.txt');
    expect(safeWorkspacePath('/foo/bar.txt')).toBe('/foo/bar.txt');
    expect(safeWorkspacePath('foo//bar/./baz.txt')).toBe('/foo/bar/baz.txt');
  });

  it('returns an error shape when the input contains ".."', () => {
    const result = safeWorkspacePath('../etc/passwd');
    expect(result).toEqual({ error: expect.stringContaining('Path escapes workspace root') });
  });

  it('returns an error shape when the input is empty', () => {
    const result = safeWorkspacePath('');
    expect(result).toEqual({ error: expect.stringContaining('empty') });
  });
});
