/**
 * One-shot LOCAL collector run for live verification (no Coralogix emission —
 * prints the rows the cron would emit). Run with credentials in the shell:
 *
 *   CF_ACCOUNT_ID=… CF_ANALYTICS_TOKEN=… \
 *   pnpm --filter @ice-nine/cost run-once [--solution ice-nine --prefix ice-nine-]
 */

import { collectCloudflare } from '../src/collect/cloudflare.js';

const arg = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1]! : fallback;
};

const solution = arg('solution', 'ice-nine');
const prefix = arg('prefix', 'ice-nine-');
const scope = { solution, prefixes: [prefix] };

const rows = [];
const problems: string[] = [];

if (process.env.CF_ANALYTICS_TOKEN && process.env.CF_ACCOUNT_ID) {
  const result = await collectCloudflare({
    accountId: process.env.CF_ACCOUNT_ID,
    apiToken: process.env.CF_ANALYTICS_TOKEN,
    scope,
  });
  rows.push(...result.rows);
  for (const [k, v] of Object.entries(result.errors)) problems.push(`cloudflare:${k}: ${v}`);
} else {
  problems.push('cloudflare: skipped (CF_ANALYTICS_TOKEN / CF_ACCOUNT_ID unset)');
}

console.table(
  rows.map((r) => ({
    solution: r.solution,
    env: r.env,
    provider: r.provider,
    product: r.product,
    usage: Number(r.usage.toPrecision(6)),
    unit: r.unit,
    usd: Number(r.usd.toFixed(6)),
  })),
);
console.log(`total est. USD (yesterday): ${rows.reduce((a, r) => a + r.usd, 0).toFixed(4)}`);
if (problems.length) {
  console.log('\nnotes:');
  for (const p of problems) console.log(`  - ${p}`);
}
