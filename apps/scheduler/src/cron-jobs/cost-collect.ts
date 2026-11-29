import { collectAndEmit } from '@ice-nine/cost';
import type { Env } from '../env';

/**
 * cost-collect -- daily (05:30 UTC), pulls yesterday's cloud spend and emits
 * cost gauges to Coralogix via @ice-nine/otel.
 *
 * Source: Cloudflare GraphQL Analytics (usage × published unit rates —
 * invoice-approximate; raw usage emitted alongside). Scoped to THIS
 * solution's resources only (name prefixes) — every solution runs its own
 * collector, so account-wide reads would double-count across repos.
 *
 * AI spend is NOT collected provider-side (shared keys can't attribute per
 * solution; see docs/cost-monitoring.md): it comes from `cost.ai.usd`
 * emitted by app code and the gen_ai.usage.cost_total span attribute.
 *
 * Like metrics-tick, this job does NOT enqueue anything and never throws:
 * a missing credential skips that provider, a provider failure is logged.
 */
export const cron = '30 5 * * *';

/** This solution's scope. Forks adjust prefixes/prodNames to their naming. */
const SCOPE = {
  solution: 'ice-nine',
  prefixes: ['ice-nine-'],
  // Cross-env resources (env 'shared') — without this the Logpush bucket,
  // usually the largest R2 line item, would classify as 'preview'.
  sharedNames: ['ice-nine-shared-logs'],
};

export async function handle(_controller: ScheduledController, env: Env): Promise<void> {
  const summary = await collectAndEmit({
    cloudflare:
      env.CF_ANALYTICS_TOKEN && env.CF_ACCOUNT_ID
        ? { accountId: env.CF_ACCOUNT_ID, apiToken: env.CF_ANALYTICS_TOKEN, scope: SCOPE }
        : undefined,
  });
  console.log(
    JSON.stringify({
      message: 'cost-collect: done',
      rows: summary.rows,
      usdTotal: summary.usdTotal,
      skipped: summary.skipped,
      errors: summary.errors,
    }),
  );
}
