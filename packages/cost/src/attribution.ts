/**
 * Solution scoping + env derivation for cost metrics.
 *
 * DESIGN: one collector runs PER SOLUTION, each keeping only its own
 * resources — never account-wide attribution. All solutions share one
 * Cloudflare account, so an account-wide collector in each repo would
 * double-count; instead every collector filters usage rows to its own name
 * prefixes and tags each metric with `solution` + `env`.
 */

export interface SolutionScope {
  /** Solution slug emitted as the `solution` attribute (e.g. 'ice-nine'). */
  solution: string;
  /** Resource-name prefixes that belong to this solution ('ice-nine-'). */
  prefixes: string[];
  /**
   * Exact resource names that are PRODUCTION despite carrying no env suffix.
   * Some solutions run a prod+preview topology with no dev/staging tiers
   * (meetsum: `meetsum-worker` IS prod — bare names, previews get slugs).
   * Empty for solutions whose prod names are suffixed
   * (template: `ice-nine-*-prod`).
   */
  prodNames?: string[];
  /**
   * Exact resource names that serve EVERY environment (e.g. the Logpush
   * bucket `ice-nine-shared-logs`). Classified as env 'shared' so their
   * spend — often the largest R2 line item — doesn't skew any one env's
   * numbers (unlisted, they'd fall through to 'preview').
   */
  sharedNames?: string[];
}

/** Does this resource name belong to the scope? */
export function inScope(name: string, scope: SolutionScope): boolean {
  return scope.prefixes.some((p) => name.startsWith(p));
}

const KNOWN_ENVS = ['dev', 'staging', 'prod'] as const;

/**
 * Derive the `env` attribute from a resource name:
 *  1. an exact `prodNames` match is 'prod' — checked FIRST, because in
 *     prod+preview topologies production resources may carry template-
 *     heritage suffixes (meetsum's prod queue is literally
 *     `meetsum-main-dev`); an exact match always beats the heuristic;
 *  2. an exact `sharedNames` match is 'shared' (cross-env resources like
 *     the Logpush bucket);
 *  3. explicit -dev/-staging/-prod suffix — with a trailing `-dlq` stripped
 *     first, so `ice-nine-main-dev-dlq` classifies as 'dev', not preview;
 *  4. anything else in scope is a per-PR preview slug → 'preview'.
 */
export function envFor(name: string, scope: SolutionScope): string {
  if (scope.prodNames?.includes(name)) return 'prod';
  if (scope.sharedNames?.includes(name)) return 'shared';
  const base = name.endsWith('-dlq') ? name.slice(0, -'-dlq'.length) : name;
  for (const env of KNOWN_ENVS) {
    if (base.endsWith(`-${env}`)) return env;
  }
  return 'preview';
}
