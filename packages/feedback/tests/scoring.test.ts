import { describe, expect, it } from 'vitest';
import { exactMatchScore, normalizeJson } from '../src/scoring';

describe('normalizeJson', () => {
  it('sorts object keys recursively and trims strings', () => {
    expect(normalizeJson({ b: ' x ', a: { d: 1, c: 2 } })).toEqual({ a: { c: 2, d: 1 }, b: 'x' });
  });
});

describe('exactMatchScore', () => {
  it('returns 1 for deep-equal after normalization', () => {
    expect(exactMatchScore({ a: 1, b: 'x' }, { b: 'x ', a: 1 })).toBe(1);
  });
  it('returns fraction of matching top-level fields for objects', () => {
    expect(exactMatchScore({ a: 1, b: 2 }, { a: 1, b: 3 })).toBe(0.5);
  });
  it('returns 0 for non-equal scalars', () => {
    expect(exactMatchScore('yes', 'no')).toBe(0);
  });
});
