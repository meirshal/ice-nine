/** Deterministic quality scoring for structured outputs. */
export function normalizeJson(v: unknown): unknown {
  if (typeof v === 'string') return v.trim();
  if (Array.isArray(v)) return v.map(normalizeJson);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, val]) => [k, normalizeJson(val)]),
    );
  }
  return v;
}

function deepEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * 1.0 when deep-equal after normalization. For two objects, falls back to the
 * fraction of expected top-level fields whose values match. Anything else: 0.
 */
export function exactMatchScore(expected: unknown, actual: unknown): number {
  const e = normalizeJson(expected);
  const a = normalizeJson(actual);
  if (deepEqual(e, a)) return 1;
  if (e && a && typeof e === 'object' && typeof a === 'object' && !Array.isArray(e) && !Array.isArray(a)) {
    const keys = Object.keys(e as Record<string, unknown>);
    if (keys.length === 0) return 0;
    const hits = keys.filter((k) =>
      deepEqual((e as Record<string, unknown>)[k], (a as Record<string, unknown>)[k]),
    ).length;
    return hits / keys.length;
  }
  return 0;
}
