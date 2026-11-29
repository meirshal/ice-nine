/**
 * Cloudflare published unit rates.
 *
 * There is NO Cloudflare API that returns these — they exist only on the
 * pricing docs pages (verified 2026-08-02). Each constant carries its
 * source URL; `scripts/check-price-drift.mjs` (CI job `price-drift`) fetches
 * those pages and FAILS when a published number no longer matches, so
 * maintenance is "CI tells you when Cloudflare changes a price".
 *
 * Dollar figures derived from these are invoice-APPROXIMATE (no included-
 * allowance netting, no plan base fees). The raw usage metrics are emitted
 * alongside (`cost.provider.usage`) so dashboards survive a stale constant.
 */

export interface UnitPrice {
  /** USD per `unit`. */
  usd: number;
  /** The unit the price applies to (e.g. 'million requests', 'GB-month'). */
  unit: string;
  /** Pricing docs page the number was read from. */
  source: string;
  /** Date the constant was last verified against the docs. */
  asOf: string;
}

const WORKERS_PRICING = 'https://developers.cloudflare.com/workers/platform/pricing/';
const DO_PRICING = 'https://developers.cloudflare.com/durable-objects/platform/pricing/';
const R2_PRICING = 'https://developers.cloudflare.com/r2/pricing/';
const KV_PRICING = 'https://developers.cloudflare.com/kv/platform/pricing/';
const QUEUES_PRICING = 'https://developers.cloudflare.com/queues/platform/pricing/';
const CONTAINERS_PRICING = 'https://developers.cloudflare.com/containers/pricing/';

const ASOF = '2026-08-02';

export const CF_PRICES = {
  /** Workers Paid: beyond the included 10M requests/month. */
  workersRequestsPerMillion: {
    usd: 0.3,
    unit: 'million requests',
    source: WORKERS_PRICING,
    asOf: ASOF,
  },
  /** Workers Paid: beyond the included 30M CPU-ms/month. */
  workersCpuPerMillionMs: {
    usd: 0.02,
    unit: 'million CPU-ms',
    source: WORKERS_PRICING,
    asOf: ASOF,
  },
  doRequestsPerMillion: {
    usd: 0.15,
    unit: 'million requests',
    source: DO_PRICING,
    asOf: ASOF,
  },
  /** DO active duration, billed at 128MB per active object. */
  doDurationPerMillionGbS: {
    usd: 12.5,
    unit: 'million GB-s',
    source: DO_PRICING,
    asOf: ASOF,
  },
  doStorageGbMonth: {
    usd: 0.2,
    unit: 'GB-month',
    source: DO_PRICING,
    asOf: ASOF,
  },
  r2StorageGbMonth: {
    usd: 0.015,
    unit: 'GB-month',
    source: R2_PRICING,
    asOf: ASOF,
  },
  r2ClassAPerMillion: {
    usd: 4.5,
    unit: 'million operations',
    source: R2_PRICING,
    asOf: ASOF,
  },
  r2ClassBPerMillion: {
    usd: 0.36,
    unit: 'million operations',
    source: R2_PRICING,
    asOf: ASOF,
  },
  kvReadsPerMillion: {
    usd: 0.5,
    unit: 'million reads',
    source: KV_PRICING,
    asOf: ASOF,
  },
  kvWritesPerMillion: {
    usd: 5.0,
    unit: 'million writes',
    source: KV_PRICING,
    asOf: ASOF,
  },
  queuesOpsPerMillion: {
    usd: 0.4,
    unit: 'million operations',
    source: QUEUES_PRICING,
    asOf: ASOF,
  },
  containersMemoryPerGibS: {
    usd: 0.0000025,
    unit: 'GiB-s',
    source: CONTAINERS_PRICING,
    asOf: ASOF,
  },
  containersVcpuPerS: {
    usd: 0.00002,
    unit: 'vCPU-s',
    source: CONTAINERS_PRICING,
    asOf: ASOF,
  },
  containersDiskPerGbS: {
    usd: 0.00000007,
    unit: 'GB-s',
    source: CONTAINERS_PRICING,
    asOf: ASOF,
  },
} as const satisfies Record<string, UnitPrice>;

export type CfPriceKey = keyof typeof CF_PRICES;

/** usage (in the price's unit) × unit price → USD. */
export function toUsd(key: CfPriceKey, usageInUnits: number): number {
  return usageInUnits * CF_PRICES[key].usd;
}
