import { describe, expect, it, vi } from 'vitest';
import { CF_PRICES, toUsd } from './prices.js';
import { envFor, inScope } from './attribution.js';
import {
  collectCloudflare,
  mergeByProductEnv,
  yesterdayUtc,
  type CostRow,
} from './collect/cloudflare.js';
import { collectAndEmit } from './index.js';

import type { SolutionScope } from './attribution.js';

const scope: SolutionScope = {
  solution: 'ice-nine',
  prefixes: ['ice-nine-'],
};

const meetsumScope = {
  solution: 'meetsum',
  prefixes: ['meetsum-'],
  prodNames: ['meetsum-worker', 'meetsum-media'],
};

describe('prices', () => {
  it('toUsd multiplies usage by the unit rate', () => {
    expect(toUsd('workersRequestsPerMillion', 2)).toBeCloseTo(0.6, 10);
    expect(toUsd('containersVcpuPerS', 1000)).toBeCloseTo(0.02, 10);
  });

  it('every price carries a source URL and asOf date', () => {
    for (const price of Object.values(CF_PRICES)) {
      expect(price.source).toMatch(/^https:\/\/developers\.cloudflare\.com\//);
      expect(price.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(price.usd).toBeGreaterThan(0);
    }
  });
});

describe('attribution', () => {
  it('inScope filters by prefix', () => {
    expect(inScope('ice-nine-api-app-1-dev', scope)).toBe(true);
    expect(inScope('meetsum-worker', scope)).toBe(false);
  });

  it('envFor: explicit suffix wins', () => {
    expect(envFor('ice-nine-api-app-1-dev', scope)).toBe('dev');
    expect(envFor('ice-nine-web-app-1-staging', scope)).toBe('staging');
    expect(envFor('ice-nine-web-app-1-prod', scope)).toBe('prod');
  });

  it('envFor: unsuffixed is preview for suffixed-convention solutions', () => {
    expect(envFor('ice-nine-api-app-1-securityfix-alerts-202', scope)).toBe('preview');
  });

  it('envFor: prodNames marks unsuffixed prod names as prod (prod+preview topology), previews stay preview', () => {
    expect(envFor('meetsum-worker', meetsumScope)).toBe('prod');
    expect(envFor('meetsum-worker-transcribe-duration-ch', meetsumScope)).toBe('preview');
  });

  it('envFor: DLQs classify with their queue env, not preview', () => {
    expect(envFor('ice-nine-main-dev-dlq', scope)).toBe('dev');
    expect(envFor('ice-nine-main-staging-dlq', scope)).toBe('staging');
    expect(envFor('ice-nine-main-prod-dlq', scope)).toBe('prod');
    // preview DLQs still classify as preview
    expect(envFor('ice-nine-main-somefix-123-dlq', scope)).toBe('preview');
  });

  it('envFor: sharedNames classify cross-env resources as shared', () => {
    const withShared = { ...scope, sharedNames: ['ice-nine-shared-logs'] };
    expect(envFor('ice-nine-shared-logs', withShared)).toBe('shared');
    // without the listing it would fall through to preview — the bug this guards
    expect(envFor('ice-nine-shared-logs', scope)).toBe('preview');
  });

  it('envFor: exact prodNames match BEATS a misleading env suffix (template-heritage prod names)', () => {
    // meetsum's production queue/bucket literally end in -dev.
    const scope = {
      solution: 'meetsum',
      prefixes: ['meetsum-'],
      prodNames: ['meetsum-main-dev', 'meetsum-uploads-dev'],
    };
    expect(envFor('meetsum-main-dev', scope)).toBe('prod');
    expect(envFor('meetsum-uploads-dev', scope)).toBe('prod');
    // non-listed -dev names still classify by suffix
    expect(envFor('meetsum-scratch-dev', scope)).toBe('dev');
  });
});

describe('mergeByProductEnv', () => {
  it('sums usage and usd for the same (product, env), keeps pairs apart', () => {
    const base: Omit<CostRow, 'product' | 'env' | 'usage' | 'usd'> = {
      solution: 's',
      provider: 'cloudflare',
      unit: 'u',
    };
    const merged = mergeByProductEnv([
      { ...base, product: 'workers-cpu', env: 'dev', usage: 1, usd: 0.1 },
      { ...base, product: 'workers-cpu', env: 'dev', usage: 2, usd: 0.2 },
      { ...base, product: 'workers-cpu', env: 'prod', usage: 5, usd: 0.5 },
    ]);
    expect(merged).toHaveLength(2);
    const dev = merged.find((r) => r.env === 'dev')!;
    expect(dev.usage).toBeCloseTo(3);
    expect(dev.usd).toBeCloseTo(0.3);
  });
});

describe('collectCloudflare', () => {
  const gqlResponse = (account: Record<string, unknown>) =>
    new Response(JSON.stringify({ data: { viewer: { accounts: [account] } } }), {
      headers: { 'content-type': 'application/json' },
    });

  it('scopes to prefixes, derives env, prices usage — dataset errors isolated', async () => {
    const fetchMock = vi.fn(async (url: unknown, init?: RequestInit) => {
      // REST lookups (queues / containers app names) have no body.
      if (String(url).includes('/containers/applications')) {
        return new Response(
          JSON.stringify({ result: [{ id: 'app1', name: 'ice-nine-media-dev' }] }),
          { headers: { 'content-type': 'application/json' } },
        );
      }
      if (String(url).includes('/queues')) {
        return new Response(JSON.stringify({ result: [] }), {
          headers: { 'content-type': 'application/json' },
        });
      }
      const query = String(JSON.parse(String(init?.body)).query);
      if (query.includes('workersInvocationsAdaptive')) {
        return gqlResponse({
          workersInvocationsAdaptive: [
            { dimensions: { scriptName: 'ice-nine-api-app-1-dev' }, sum: { requests: 2_000_000, cpuTimeUs: 5_000_000_000 } },
            { dimensions: { scriptName: 'meetsum-worker' }, sum: { requests: 9_000_000, cpuTimeUs: 1 } },
          ],
        });
      }
      if (query.includes('durableObjectsInvocationsAdaptiveGroups')) {
        return gqlResponse({
          durableObjectsInvocationsAdaptiveGroups: [
            { dimensions: { name: 'ice-nine-agent-1-dev' }, sum: { requests: 1_000_000 } },
          ],
          durableObjectsPeriodicGroups: [],
          durableObjectsStorageGroups: [{ max: { storedBytes: 3e10 } }],
        });
      }
      if (query.includes('containersUsageAdaptiveGroups')) {
        return gqlResponse({
          containersUsageAdaptiveGroups: [
            { dimensions: { applicationId: 'app1' }, sum: { cpuTimeSec: 1000, allocatedMemory: 4e9, allocatedDisk: 2e9 } },
          ],
        });
      }
      // Every other dataset: simulate a schema failure — must not break the run.
      return new Response(JSON.stringify({ errors: [{ message: 'unknown field' }] }), {
        headers: { 'content-type': 'application/json' },
      });
    });

    const { rows, errors } = await collectCloudflare({
      accountId: 'acc',
      apiToken: 'tok',
      scope,
      date: '2026-08-01',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    // meetsum rows filtered out; workers rows priced.
    const reqRow = rows.find((r) => r.product === 'workers-requests')!;
    expect(reqRow.env).toBe('dev');
    expect(reqRow.usage).toBeCloseTo(2); // million requests
    expect(reqRow.usd).toBeCloseTo(0.6);
    const cpuRow = rows.find((r) => r.product === 'workers-cpu')!;
    expect(cpuRow.usage).toBeCloseTo(5); // million CPU-ms
    expect(cpuRow.usd).toBeCloseTo(0.1);
    // containers: cpuTimeSec priced at the published vCPU-s rate (lower
    // bound); allocated memory emitted usage-only
    const vcpu = rows.find((r) => r.product === 'containers-vcpu')!;
    expect(vcpu.usd).toBeCloseTo(1000 * 0.00002);
    const mem = rows.find((r) => r.product === 'containers-memory-allocated')!;
    expect(mem.usd).toBe(0);
    // DO storage has no name dimension → account-wide: usage-only (usd 0)
    // under the explicit env 'account', never priced into a solution's rollup
    const doStorage = rows.find((r) => r.product === 'do-storage')!;
    expect(doStorage.env).toBe('account');
    expect(doStorage.usd).toBe(0);
    expect(doStorage.usage).toBeGreaterThan(0);
    // failed datasets recorded, not thrown
    expect(Object.keys(errors)).toEqual(
      expect.arrayContaining(['r2', 'queues', 'workflows']),
    );
    expect(rows.some((r) => r.solution !== 'ice-nine')).toBe(false);
  });

  it('yesterdayUtc returns the prior UTC day', () => {
    expect(yesterdayUtc(new Date('2026-08-02T00:30:00Z'))).toBe('2026-08-01');
  });
});

describe('collectAndEmit', () => {
  it('skips collection without credentials', async () => {
    const summary = await collectAndEmit({});
    expect(summary.skipped).toEqual(['cloudflare']);
    expect(summary.rows).toBe(0);
    expect(summary.usdTotal).toBe(0);
  });
});
