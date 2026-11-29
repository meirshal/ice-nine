/**
 * Cloudflare usage → cost rows, via the GraphQL Analytics API.
 *
 * Queries yesterday's (UTC) usage per dataset, grouped by resource name,
 * keeps only rows in the solution's scope (client-side prefix filter — the
 * read token sees the whole account, but each solution's collector only
 * KEEPS its own rows, which is what prevents cross-repo double-counting),
 * multiplies by the published unit rates from `../prices`.
 *
 * Dollar figures are invoice-approximate (no included allowances, no base
 * fees) — raw usage is emitted alongside. Each dataset query is independent:
 * one failing never blocks the others.
 *
 * NOTE on Workflows: Workflows are billed as Workers CPU (already captured
 * by the Workers dataset for the hosting script), so we emit workflows usage
 * (runs, wall time) WITHOUT a USD figure to avoid double-counting.
 */

import { CF_PRICES, toUsd } from '../prices.js';
import { envFor, inScope, type SolutionScope } from '../attribution.js';

export interface CostRow {
  solution: string;
  env: string;
  provider: 'cloudflare' | 'openai' | 'anthropic';
  product: string;
  /** Raw usage amount in `unit`. */
  usage: number;
  unit: string;
  /** Approximated USD (0 for usage-only rows, e.g. workflows). */
  usd: number;
}

export interface CloudflareCollectorOpts {
  accountId: string;
  /** Token with Account Analytics: Read. */
  apiToken: string;
  scope: SolutionScope;
  /** UTC day to collect, YYYY-MM-DD (defaults to yesterday). */
  date?: string;
  fetchImpl?: typeof fetch;
}

const GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql';

export function yesterdayUtc(now = new Date()): string {
  const d = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

interface GqlResponse {
  data?: { viewer?: { accounts?: Array<Record<string, unknown>> } };
  errors?: Array<{ message: string }>;
}

async function gql(
  opts: CloudflareCollectorOpts,
  query: string,
  variables: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const doFetch = opts.fetchImpl ?? fetch;
  const res = await doFetch(GRAPHQL_URL, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${opts.apiToken}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) {
    throw new Error(`cf graphql: HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
  }
  const body = (await res.json()) as GqlResponse;
  if (body.errors?.length) {
    throw new Error(`cf graphql: ${body.errors.map((e) => e.message).join('; ')}`.slice(0, 300));
  }
  const account = body.data?.viewer?.accounts?.[0];
  if (!account) throw new Error('cf graphql: empty accounts in response');
  return account;
}

type Group = { dimensions?: Record<string, unknown>; sum?: Record<string, unknown>; max?: Record<string, unknown> };

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Workers: requests + CPU time per script. */
async function collectWorkers(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  const account = await gql(
    o,
    `query ($accountTag: string!, $date: string!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        workersInvocationsAdaptive(limit: 10000, filter: { date: $date }) {
          dimensions { scriptName }
          sum { requests cpuTimeUs }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  const groups = (account.workersInvocationsAdaptive ?? []) as Group[];
  const rows: CostRow[] = [];
  for (const g of groups) {
    const name = str(g.dimensions?.scriptName);
    if (!name || !inScope(name, o.scope)) continue;
    const env = envFor(name, o.scope);
    const requests = num(g.sum?.requests);
    const cpuMs = num(g.sum?.cpuTimeUs) / 1000;
    rows.push(
      row(o, env, 'workers-requests', requests / 1e6, CF_PRICES.workersRequestsPerMillion.unit, toUsd('workersRequestsPerMillion', requests / 1e6)),
      row(o, env, 'workers-cpu', cpuMs / 1e6, CF_PRICES.workersCpuPerMillionMs.unit, toUsd('workersCpuPerMillionMs', cpuMs / 1e6)),
    );
  }
  return mergeByProductEnv(rows);
}

/**
 * Durable Objects: requests + active duration (GB-s at 128MB) + storage.
 * Dimension is `name` (the DO namespace's script/worker name) — verified via
 * live schema introspection; `scriptName` does not exist on these datasets.
 */
async function collectDurableObjects(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  const account = await gql(
    o,
    `query ($accountTag: string!, $date: string!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { name }
          sum { requests }
        }
        durableObjectsPeriodicGroups(limit: 10000, filter: { date: $date }) {
          dimensions { name }
          sum { activeTime }
        }
        durableObjectsStorageGroups(limit: 10000, filter: { date: $date }) {
          max { storedBytes }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  const rows: CostRow[] = [];
  for (const g of (account.durableObjectsInvocationsAdaptiveGroups ?? []) as Group[]) {
    const name = str(g.dimensions?.name);
    if (!name || !inScope(name, o.scope)) continue;
    const requests = num(g.sum?.requests);
    rows.push(row(o, envFor(name, o.scope), 'do-requests', requests / 1e6, CF_PRICES.doRequestsPerMillion.unit, toUsd('doRequestsPerMillion', requests / 1e6)));
  }
  for (const g of (account.durableObjectsPeriodicGroups ?? []) as Group[]) {
    const name = str(g.dimensions?.name);
    if (!name || !inScope(name, o.scope)) continue;
    // activeTime is µs of active wall time; billed at 128MB (0.125 GB).
    const gbS = (num(g.sum?.activeTime) / 1e6) * 0.125;
    rows.push(row(o, envFor(name, o.scope), 'do-duration', gbS / 1e6, CF_PRICES.doDurationPerMillionGbS.unit, toUsd('doDurationPerMillionGbS', gbS / 1e6)));
  }
  // Storage groups have no name dimension, so this figure is ACCOUNT-WIDE —
  // it cannot be attributed to this solution (every solution's collector
  // sees the same total, so pricing it would double-count across repos).
  // Emit usage-only (usd 0) under the explicit env 'account' so the number
  // stays observable without polluting any solution's USD rollup.
  const storedBytes = ((account.durableObjectsStorageGroups ?? []) as Group[]).reduce(
    (acc, g) => acc + num(g.max?.storedBytes),
    0,
  );
  if (storedBytes > 0) {
    const gbMonth = (storedBytes / 1e9 / 30) * 1; // one day's share of a GB-month
    rows.push(row(o, 'account', 'do-storage', gbMonth, CF_PRICES.doStorageGbMonth.unit, 0));
  }
  return mergeByProductEnv(rows);
}

/** R2: storage (max bytes per bucket) + Class A/B operations. */
async function collectR2(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  const account = await gql(
    o,
    `query ($accountTag: string!, $date: Date!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        r2OperationsAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { bucketName actionType }
          sum { requests }
        }
        r2StorageAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { bucketName }
          max { payloadSize metadataSize }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  // Class A (mutating/list) vs Class B (read) operation types per R2 docs.
  const CLASS_A = new Set([
    'ListBuckets', 'PutBucket', 'ListObjects', 'PutObject', 'CopyObject',
    'CompleteMultipartUpload', 'CreateMultipartUpload', 'UploadPart',
    'UploadPartCopy', 'ListMultipartUploads', 'ListParts', 'PutBucketEncryption',
    'PutBucketCors', 'PutBucketLifecycleConfiguration',
  ]);
  const rows: CostRow[] = [];
  for (const g of (account.r2OperationsAdaptiveGroups ?? []) as Group[]) {
    const name = str(g.dimensions?.bucketName);
    if (!name || !inScope(name, o.scope)) continue;
    const requests = num(g.sum?.requests);
    const isA = CLASS_A.has(str(g.dimensions?.actionType));
    rows.push(
      isA
        ? row(o, envFor(name, o.scope), 'r2-class-a', requests / 1e6, CF_PRICES.r2ClassAPerMillion.unit, toUsd('r2ClassAPerMillion', requests / 1e6))
        : row(o, envFor(name, o.scope), 'r2-class-b', requests / 1e6, CF_PRICES.r2ClassBPerMillion.unit, toUsd('r2ClassBPerMillion', requests / 1e6)),
    );
  }
  for (const g of (account.r2StorageAdaptiveGroups ?? []) as Group[]) {
    const name = str(g.dimensions?.bucketName);
    if (!name || !inScope(name, o.scope)) continue;
    const bytes = num(g.max?.payloadSize) + num(g.max?.metadataSize);
    const gbMonthShare = (bytes / 1e9 / 30) * 1; // one day's share
    rows.push(row(o, envFor(name, o.scope), 'r2-storage', gbMonthShare, CF_PRICES.r2StorageGbMonth.unit, toUsd('r2StorageGbMonth', gbMonthShare)));
  }
  return mergeByProductEnv(rows);
}

/**
 * Queues: operations. The dataset's only identity dimension is `queueId`
 * (verified via introspection — there is no queueName), so queue NAMES are
 * resolved through one REST call and ids mapped back for scoping.
 */
async function collectQueues(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  const doFetch = o.fetchImpl ?? fetch;
  const listRes = await doFetch(
    `https://api.cloudflare.com/client/v4/accounts/${o.accountId}/queues?per_page=100`,
    { headers: { authorization: `Bearer ${o.apiToken}` } },
  );
  if (!listRes.ok) throw new Error(`queues list: HTTP ${listRes.status}`);
  const listBody = (await listRes.json()) as {
    result?: Array<{ queue_id?: string; queue_name?: string }>;
  };
  const idToName = new Map<string, string>();
  for (const q of listBody.result ?? []) {
    if (q.queue_id && q.queue_name) idToName.set(q.queue_id, q.queue_name);
  }

  const account = await gql(
    o,
    `query ($accountTag: string!, $date: Date!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        queueMessageOperationsAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { queueId }
          sum { billableOperations }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  const rows: CostRow[] = [];
  for (const g of (account.queueMessageOperationsAdaptiveGroups ?? []) as Group[]) {
    const name = idToName.get(str(g.dimensions?.queueId)) ?? '';
    if (!name || !inScope(name, o.scope)) continue;
    const ops = num(g.sum?.billableOperations);
    rows.push(row(o, envFor(name, o.scope), 'queues-ops', ops / 1e6, CF_PRICES.queuesOpsPerMillion.unit, toUsd('queuesOpsPerMillion', ops / 1e6)));
  }
  return mergeByProductEnv(rows);
}

/**
 * Containers. The live schema (introspected) exposes `label` as the identity
 * dimension and `cpuTimeSec` / `allocatedMemory` / `allocatedDisk` sums —
 * NOT pre-computed GiB-s/vCPU-s billing units. v1 therefore prices only
 * `cpuTimeSec` (× the published vCPU-s rate — a LOWER BOUND, since billing
 * charges allocated-while-running, not CPU consumed) and emits allocated
 * memory/disk as usage-only rows. Refine against a real invoice.
 */
async function collectContainers(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  // The dataset's identity dimension is applicationId; application NAMES
  // (worker-name-prefixed, e.g. `meetsum-media-…-mediacontainer`) come from
  // one REST call so prefix scoping works.
  const doFetch = o.fetchImpl ?? fetch;
  const listRes = await doFetch(
    `https://api.cloudflare.com/client/v4/accounts/${o.accountId}/containers/applications?per_page=100`,
    { headers: { authorization: `Bearer ${o.apiToken}` } },
  );
  if (!listRes.ok) throw new Error(`containers list: HTTP ${listRes.status}`);
  const listBody = (await listRes.json()) as { result?: Array<{ id?: string; name?: string }> };
  const idToName = new Map<string, string>();
  for (const a of listBody.result ?? []) {
    if (a.id && a.name) idToName.set(a.id, a.name);
  }

  const account = await gql(
    o,
    `query ($accountTag: string!, $date: Date!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        containersUsageAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { applicationId }
          sum { cpuTimeSec allocatedMemory allocatedDisk }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  const rows: CostRow[] = [];
  for (const g of (account.containersUsageAdaptiveGroups ?? []) as Group[]) {
    const name = idToName.get(str(g.dimensions?.applicationId)) ?? '';
    if (!name || !inScope(name, o.scope)) continue;
    const env = envFor(name, o.scope);
    const vcpuS = num(g.sum?.cpuTimeSec);
    rows.push(
      row(o, env, 'containers-vcpu', vcpuS, CF_PRICES.containersVcpuPerS.unit, toUsd('containersVcpuPerS', vcpuS)),
      row(o, env, 'containers-memory-allocated', num(g.sum?.allocatedMemory), 'bytes', 0),
      row(o, env, 'containers-disk-allocated', num(g.sum?.allocatedDisk), 'bytes', 0),
    );
  }
  return mergeByProductEnv(rows);
}

/** Workflows: usage-only (billed via Workers CPU — no USD to avoid double count). */
async function collectWorkflows(o: CloudflareCollectorOpts, date: string): Promise<CostRow[]> {
  const account = await gql(
    o,
    `query ($accountTag: string!, $date: Date!) {
      viewer { accounts(filter: { accountTag: $accountTag }) {
        workflowsAdaptiveGroups(limit: 10000, filter: { date: $date }) {
          dimensions { workflowName }
          count
          sum { wallTime }
        }
      } }
    }`,
    { accountTag: o.accountId, date },
  );
  const rows: CostRow[] = [];
  for (const g of (account.workflowsAdaptiveGroups ?? []) as Array<Group & { count?: number }>) {
    const name = str(g.dimensions?.workflowName);
    if (!name || !inScope(name, o.scope)) continue;
    rows.push(row(o, envFor(name, o.scope), 'workflows-runs', num(g.count), 'runs', 0));
  }
  return mergeByProductEnv(rows);
}

function row(
  o: CloudflareCollectorOpts,
  env: string,
  product: string,
  usage: number,
  unit: string,
  usd: number,
): CostRow {
  return { solution: o.scope.solution, env, provider: 'cloudflare', product, usage, unit, usd };
}

/** Sum rows sharing (product, env) so one gauge point is emitted per pair. */
export function mergeByProductEnv(rows: CostRow[]): CostRow[] {
  const merged = new Map<string, CostRow>();
  for (const r of rows) {
    const key = `${r.product}|${r.env}`;
    const cur = merged.get(key);
    if (cur) {
      cur.usage += r.usage;
      cur.usd += r.usd;
    } else {
      merged.set(key, { ...r });
    }
  }
  return [...merged.values()];
}

const DATASETS: Array<[string, (o: CloudflareCollectorOpts, date: string) => Promise<CostRow[]>]> = [
  ['workers', collectWorkers],
  ['durable-objects', collectDurableObjects],
  ['r2', collectR2],
  ['queues', collectQueues],
  ['containers', collectContainers],
  ['workflows', collectWorkflows],
];

export interface CollectorResult {
  rows: CostRow[];
  /** Datasets that failed (name → error message) — logged, never thrown. */
  errors: Record<string, string>;
}

export async function collectCloudflare(opts: CloudflareCollectorOpts): Promise<CollectorResult> {
  const date = opts.date ?? yesterdayUtc();
  const rows: CostRow[] = [];
  const errors: Record<string, string> = {};
  // Sequential on purpose: the GraphQL API rate-limits per token, and a daily
  // collector has no latency budget worth parallelism.
  for (const [name, fn] of DATASETS) {
    try {
      rows.push(...(await fn(opts, date)));
    } catch (error) {
      errors[name] = error instanceof Error ? error.message : String(error);
    }
  }
  return { rows, errors };
}
