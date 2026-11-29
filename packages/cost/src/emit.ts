/**
 * Cost metric emission over the existing @ice-nine/otel pipeline.
 *
 * Both helpers are no-ops outside an instrumented invocation (same rule as
 * every otel wrapper): `emitGauge` reads the ambient invocation and drops
 * the point when telemetry is disabled.
 *
 * Metric contract: `solution` + `env` attributes are MANDATORY on
 * every cost metric — dashboards split by project and environment.
 */

import { emitGauge } from '@ice-nine/otel';
import type { CostRow } from './collect/cloudflare.js';

/** Provider spend rows (daily collector) → cost.provider.usd / .usage. */
export function emitProviderCosts(rows: CostRow[]): void {
  for (const r of rows) {
    const attrs = {
      solution: r.solution,
      env: r.env,
      provider: r.provider,
      product: r.product,
    };
    if (r.usd > 0) emitGauge('cost.provider.usd', r.usd, attrs);
    emitGauge('cost.provider.usage', r.usage, { ...attrs, unit: r.unit });
  }
}

export interface ItemCost {
  solution: string;
  env: string;
  /** The processed item — meeting id, workflow run id, session id. */
  itemId: string;
  usd: number;
  /** Optional drill-down attrs (emitted, no v1 dashboard widget). */
  stage?: string;
  model?: string;
}

/**
 * Per-item AI cost (`cost.ai.usd`) — call wherever app code computes the
 * exact cost of processing one item (the number that today only lands in a
 * DB column). This is the unit-economics foundation.
 */
export function emitItemCost(cost: ItemCost): void {
  emitGauge('cost.ai.usd', cost.usd, {
    solution: cost.solution,
    env: cost.env,
    item_id: cost.itemId,
    ...(cost.stage ? { stage: cost.stage } : {}),
    ...(cost.model ? { model: cost.model } : {}),
  });
}
