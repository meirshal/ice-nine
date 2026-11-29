/**
 * @ice-nine/cost — cloud cost monitoring.
 *
 * A per-solution daily collector for Cloudflare usage (GraphQL Analytics ×
 * published unit rates), emitted as OTel gauges over @ice-nine/otel →
 * Coralogix. Plus `emitItemCost` for per-item AI unit economics from app
 * code.
 *
 * AI PROVIDER COSTS (OpenAI/Anthropic org cost APIs) ARE DELIBERATELY NOT
 * COLLECTED HERE: all solutions currently share provider keys in one
 * project/workspace, so provider-side numbers cannot be attributed per
 * solution — and Anthropic's Admin API is unavailable on individual orgs
 * anyway. AI spend comes from the sources that know their solution
 * intrinsically: `cost.ai.usd` emitted by app code (exact, per item) and
 * the `gen_ai.usage.cost_total` attribute already on every GenAI turn span.
 * Provider-side reconciliation returns once per-solution credentials exist
 * (the removed collectors live in git history).
 *
 * Design rules (see docs/cost-monitoring.md):
 *  - one collector PER SOLUTION, scoped to its own resources (no
 *    account-wide attribution — that double-counts across repos);
 *  - every metric carries `solution` + `env`;
 *  - a missing credential silently skips collection (otel no-op idiom);
 *  - a failing dataset never blocks the others.
 */

import { collectCloudflare, type CloudflareCollectorOpts, type CostRow } from './collect/cloudflare.js';
import { emitProviderCosts } from './emit.js';

export { CF_PRICES, toUsd, type UnitPrice, type CfPriceKey } from './prices.js';
export { inScope, envFor, type SolutionScope } from './attribution.js';
export {
  collectCloudflare,
  mergeByProductEnv,
  yesterdayUtc,
  type CostRow,
  type CloudflareCollectorOpts,
  type CollectorResult,
} from './collect/cloudflare.js';
export { emitProviderCosts, emitItemCost, type ItemCost } from './emit.js';

export interface CollectAndEmitOpts {
  cloudflare?: CloudflareCollectorOpts;
}

export interface CollectAndEmitSummary {
  rows: number;
  usdTotal: number;
  /** dataset → error message (collected, never thrown). */
  errors: Record<string, string>;
  skipped: string[];
}

/**
 * Run the configured collectors, emit gauges for all rows, return a summary
 * for logging. Collection is skipped when credentials are absent; dataset
 * failures are captured per dataset.
 */
export async function collectAndEmit(opts: CollectAndEmitOpts): Promise<CollectAndEmitSummary> {
  const rows: CostRow[] = [];
  const errors: Record<string, string> = {};
  const skipped: string[] = [];

  if (opts.cloudflare?.apiToken) {
    const result = await collectCloudflare(opts.cloudflare);
    rows.push(...result.rows);
    for (const [k, v] of Object.entries(result.errors)) errors[`cloudflare:${k}`] = v;
  } else {
    skipped.push('cloudflare');
  }

  emitProviderCosts(rows);
  return {
    rows: rows.length,
    usdTotal: Number(rows.reduce((acc, r) => acc + r.usd, 0).toFixed(6)),
    errors,
    skipped,
  };
}
