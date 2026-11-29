/**
 * Smoke + behavior tests for the order-extraction workflow
 * (`src/workflows/order-extraction.ts`), in the stubbed-FlueContext style of
 * tests/workflow.test.ts. The pre-steps (fixture seeding, PDF parse) and the
 * review-gate write are exercised against an in-memory workspace stub.
 */
import { describe, expect, it, vi } from 'vitest';
import type { FlueContext } from '@flue/runtime';
import type { Workspace } from '@cloudflare/shell';
import type { Env } from '../src/env';
import {
  ORDER_EXTRACTION_PROMPT,
  buildOrderExtractionConfig,
  route,
  run,
  type OrderExtractionInput,
} from '../src/workflows/order-extraction';

function makeWorkspace(initial: Record<string, string | Uint8Array> = {}) {
  const files = new Map<string, string | Uint8Array>(Object.entries(initial));
  const ws = {
    exists: vi.fn(async (p: string) => files.has(p)),
    readFile: vi.fn(async (p: string) => {
      const f = files.get(p);
      return typeof f === 'string' ? f : null;
    }),
    readFileBytes: vi.fn(async (p: string) => {
      const f = files.get(p);
      if (f instanceof Uint8Array) return f;
      return f !== undefined ? new TextEncoder().encode(f) : null;
    }),
    writeFile: vi.fn(async (p: string, c: string) => void files.set(p, c)),
    writeFileBytes: vi.fn(async (p: string, c: Uint8Array) => void files.set(p, c)),
  };
  return { ws: ws as unknown as Workspace, files };
}

const extraction = {
  jobs: [],
  gaps: [{ field: 'artwork', jobIds: ['J3'], severity: 'blocking' as const, reason: 'no artwork dims' }],
  quotable: false,
  summary: 'blocked',
};

function makeCtx(env: Record<string, unknown> = {}, payload: OrderExtractionInput = { trigger: 'http' }) {
  const promptSpy = vi.fn(async (_text: string, _opts: unknown) => ({
    data: extraction,
    usage: {
      input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    model: { provider: 'mock', id: 'mock-model' },
  }));
  const session = { prompt: promptSpy };
  const harness = { session: async (_name?: string) => session };
  const ctx = {
    id: 'run-test-1',
    payload,
    env: env as unknown as Env,
    req: undefined,
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    init: vi.fn(async () => harness),
  } as unknown as FlueContext<OrderExtractionInput, Env>;
  return { ctx, promptSpy };
}

describe('order-extraction module shape', () => {
  it('exports route + run + config builder (Flue static-scan contract)', () => {
    expect(typeof route).toBe('function');
    expect(typeof run).toBe('function');
    expect(typeof buildOrderExtractionConfig).toBe('function');
  });

  it('prompt pins the output invariants the fixtures rely on', () => {
    expect(ORDER_EXTRACTION_PROMPT).toContain('order-email.md');
    expect(ORDER_EXTRACTION_PROMPT).toContain('inferred');
    expect(ORDER_EXTRACTION_PROMPT).toMatch(/EMAIL WINS/);
  });
});

describe('run()', () => {
  it('seeds committed fixtures into an empty workspace, extracts PDF text, returns flat result', async () => {
    const { ws, files } = makeWorkspace();
    const { ctx, promptSpy } = makeCtx();
    const out = await run(ctx, { workspace: ws });

    expect(files.has('/order-email.md')).toBe(true);
    expect(files.has('/stock-list.md')).toBe(true);
    expect(files.has('/order.pdf')).toBe(true);
    expect(files.has('/catalog.json')).toBe(true);
    expect(files.has('/order.extracted.txt')).toBe(true);
    // The deterministic parse actually parsed the embedded PDF.
    expect(String(files.get('/order.extracted.txt'))).toContain('PW-2214');

    expect(promptSpy).toHaveBeenCalledWith(ORDER_EXTRACTION_PROMPT, expect.objectContaining({ result: expect.anything() }));
    expect(out.gaps).toEqual(extraction.gaps);
    expect(out.gapKeys).toEqual(['artwork:J3:blocking']); // deterministic, workflow-computed
    expect(out.warnings).toEqual([]); // no jobs → no validator warnings
    expect(out.quotable).toBe(false);
    expect(out.reviewId).toBeNull(); // no HYPERDRIVE bound
    expect(out.trigger).toBe('http');
  });

  it('does NOT overwrite pre-seeded files (replay convention)', async () => {
    const { ws, files } = makeWorkspace({
      '/order-email.md': 'FROZEN EMAIL',
      '/stock-list.md': 'FROZEN STOCKS',
      '/order.pdf': new Uint8Array([1, 2, 3]),
      '/order.extracted.txt': 'FROZEN EXTRACT',
      '/catalog.json': '{}',
    });
    const { ctx } = makeCtx();
    await run(ctx, { workspace: ws });
    expect(files.get('/order-email.md')).toBe('FROZEN EMAIL');
    expect(files.get('/order.extracted.txt')).toBe('FROZEN EXTRACT');
  });

  it('writes a pending ExtractionReview when HYPERDRIVE is bound', async () => {
    const created: Array<Record<string, unknown>> = [];
    vi.doMock('@ice-nine/database', () => ({
      createPrismaClient: () => ({
        extractionReview: {
          create: async (args: { data: Record<string, unknown> }) => {
            created.push(args.data);
            return { id: 'rev-1' };
          },
        },
      }),
    }));
    vi.resetModules();
    const { run: freshRun } = await import('../src/workflows/order-extraction');

    const { ws } = makeWorkspace();
    const { ctx } = makeCtx({ HYPERDRIVE: { connectionString: 'postgres://stub' } });
    const out = await freshRun(ctx, { workspace: ws });

    expect(out.reviewId).toBe('rev-1');
    expect(created[0]).toMatchObject({ runId: 'run-test-1', sourceSessionId: 'run-test-1', status: 'pending' });
    vi.doUnmock('@ice-nine/database');
    vi.resetModules();
  });
});
