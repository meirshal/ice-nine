/**
 * Review-gate endpoint tests. DB is mocked at the `withDb` seam;
 * auth follows the jose-mocking pattern of tests/auth.test.ts.
 */
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  applyCorrections,
  lowConfidenceUnresolved,
} from '../src/lib/apply-corrections';
import type { Env } from '../src/env';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const baseResult = {
  jobs: [
    {
      id: 'J3',
      fields: {
        quantity: { value: 300, confidence: 0.9, citation: 'inferred' },
        paper: { value: '', confidence: 0, citation: 'inferred' },
      },
    },
  ],
  gaps: [],
  warnings: [],
  quotable: true,
  summary: 's',
};

describe('applyCorrections', () => {
  it('replaces the value and stamps operator provenance, immutably', () => {
    const out = applyCorrections(baseResult, [{ jobId: 'J3', field: 'quantity', value: 250 }]);
    expect(out.jobs[0]!.fields.quantity).toEqual({
      value: 250,
      confidence: 1,
      citation: { doc: 'operator', locator: 'review-gate', quote: '250' },
    });
    expect(baseResult.jobs[0]!.fields.quantity.value).toBe(300); // untouched
    expect(out.jobs[0]!.fields.paper).toEqual(baseResult.jobs[0]!.fields.paper);
  });

  it('ignores unknown jobId / field', () => {
    const out = applyCorrections(baseResult, [
      { jobId: 'NOPE', field: 'quantity', value: 1 },
      { jobId: 'J3', field: 'nope', value: 1 },
    ]);
    expect(out).toEqual(baseResult);
  });
});

describe('lowConfidenceUnresolved', () => {
  it('lists sub-threshold fields that were not edited', () => {
    expect(lowConfidenceUnresolved(baseResult, [])).toEqual([{ jobId: 'J3', field: 'paper' }]);
  });
  it('an edit resolves the field', () => {
    expect(
      lowConfidenceUnresolved(baseResult, [{ jobId: 'J3', field: 'paper', value: 'vinyl' }]),
    ).toEqual([]);
  });
  it('threshold is exclusive at the boundary (0.9 is fine, 0.79 is not)', () => {
    const r = {
      jobs: [{ id: 'X', fields: { f: { value: 'v', confidence: 0.79, citation: 'inferred' } } }],
    };
    expect(lowConfidenceUnresolved(r, [])).toEqual([{ jobId: 'X', field: 'f' }]);
  });
});

// ---------------------------------------------------------------------------
// HTTP surface
// ---------------------------------------------------------------------------

const pendingRow = {
  id: 'rev-1',
  runId: 'run-1',
  sourceSessionId: 'run-1',
  result: baseResult,
  status: 'pending',
  corrections: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: new Date('2026-07-24T00:00:00Z'),
};

type MockDb = {
  extractionReview: {
    findMany: ReturnType<typeof vi.fn>;
    findUnique: ReturnType<typeof vi.fn>;
    updateMany: ReturnType<typeof vi.fn>;
  };
  agentTrace: { findFirst: ReturnType<typeof vi.fn> };
  score: { create: ReturnType<typeof vi.fn> };
};

function mockDb(overrides: {
  extractionReview?: Partial<MockDb['extractionReview']>;
  agentTrace?: Partial<MockDb['agentTrace']>;
  score?: Partial<MockDb['score']>;
} = {}): MockDb {
  return {
    extractionReview: {
      findMany: vi.fn(async () => [pendingRow]),
      findUnique: vi.fn(async () => pendingRow),
      updateMany: vi.fn(async (_args: { data: Record<string, unknown> }) => ({ count: 1 })),
      ...overrides.extractionReview,
    },
    agentTrace: { findFirst: vi.fn(async () => ({ id: 'trace-9' })), ...overrides.agentTrace },
    score: { create: vi.fn(async () => ({ id: 'score-1' })), ...overrides.score },
  };
}

let db = mockDb();
vi.mock('../src/db', () => ({ withDb: (_env: unknown, fn: (d: unknown) => unknown) => fn(db) }));

import worker from '../src/index';

function makeEnv(): Env {
  return {
    HYPERDRIVE: { connectionString: 'postgresql://app:app@localhost:5432/app' } as unknown as Hyperdrive,
    BUCKET: {} as unknown as R2Bucket,
    MAIN_QUEUE: { send: async () => undefined, sendBatch: async () => undefined } as unknown as Queue,
    KV: {} as unknown as KVNamespace,
    CF_ACCESS_TEAM: 'test-team',
    CF_ACCESS_AUD: 'test-aud',
    NODE_ENV: 'test',
    DESCOPE_PROJECT_ID: 'test-project',
    CLOUDFLARE_ACCOUNT_ID: 'test-account',
    R2_ACCESS_KEY_ID: 'test-r2-key',
    R2_SECRET_ACCESS_KEY: 'test-r2-secret',
  } as unknown as Env;
}

const ctx = {
  waitUntil: () => undefined,
  passThroughOnException: () => undefined,
} as unknown as ExecutionContext;

async function mockAuth() {
  const jose = await import('jose');
  vi.spyOn(jose, 'jwtVerify').mockResolvedValue({
    payload: {
      sub: 'cf-user-123',
      email: 'alice@example.com',
      aud: 'test-aud',
      iss: 'https://test-team.cloudflareaccess.com',
    },
    protectedHeader: { alg: 'RS256' },
    key: {} as never,
  } as never);
}

function authedFetch(path: string, init?: RequestInit) {
  const headers = new Headers(init?.headers);
  headers.set('cf-access-jwt-assertion', 'stub-jwt');
  return worker.fetch(new Request(`http://localhost${path}`, { ...init, headers }), makeEnv(), ctx);
}

function resolveReq(body: Record<string, unknown>) {
  return authedFetch('/reviews/rev-1/resolve', {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { 'content-type': 'application/json' },
  });
}

describe('reviews API', () => {
  beforeEach(async () => {
    db = mockDb();
    await mockAuth();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('401s without a JWT', async () => {
    const res = await worker.fetch(new Request('http://localhost/reviews'), makeEnv(), ctx);
    expect(res.status).toBe(401);
  });

  it('lists pending reviews as projections', async () => {
    const res = await authedFetch('/reviews?status=pending');
    expect(res.status).toBe(200);
    const body = (await res.json()) as { reviews: Array<Record<string, unknown>> };
    expect(body.reviews[0]).toMatchObject({ id: 'rev-1', status: 'pending', jobCount: 1, gapCount: 0 });
  });

  it('returns a structured 503 when the DB is unavailable — WITHOUT leaking the driver error (Q3)', async () => {
    db = mockDb({
      extractionReview: {
        findMany: vi.fn(async () => Promise.reject(new Error('connect ETIMEDOUT db.internal.host:5432'))),
      },
    });
    const res = await authedFetch('/reviews');
    expect(res.status).toBe(503);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ retryable: true });
    expect(JSON.stringify(body)).not.toContain('db.internal.host'); // driver internals stay server-side
  });

  it('gets one review; 404s unknown ids', async () => {
    expect((await authedFetch('/reviews/rev-1')).status).toBe(200);
    db = mockDb({ extractionReview: { findUnique: vi.fn(async () => null) } });
    expect((await authedFetch('/reviews/nope')).status).toBe(404);
  });

  it('REJECTS resolve with unedited low-confidence fields and no acknowledgment (server-enforced gate)', async () => {
    const res = await resolveReq({ corrections: [] });
    expect(res.status).toBe(400);
    expect((await res.json()) as object).toMatchObject({
      unresolved: [{ jobId: 'J3', field: 'paper' }],
    });
    expect(db.extractionReview.updateMany).not.toHaveBeenCalled();
  });

  it('resolves when the low-confidence field is edited (no ack needed)', async () => {
    const res = await resolveReq({
      corrections: [{ jobId: 'J3', field: 'paper', value: 'clear vinyl' }],
    });
    expect(res.status).toBe(200);
  });

  it('resolve with ack applies corrections INTO result with operator provenance and writes an edited Score', async () => {
    const res = await resolveReq({
      corrections: [{ jobId: 'J3', field: 'quantity', value: 250 }],
      acknowledgeLowConfidence: true,
    });
    expect(res.status).toBe(200);
    const updateData = (db.extractionReview.updateMany.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(updateData).toMatchObject({ status: 'approved', decidedBy: 'alice@example.com' });
    const storedResult = updateData.result as typeof baseResult;
    expect(storedResult.jobs[0]!.fields.quantity).toEqual({
      value: 250,
      confidence: 1,
      citation: { doc: 'operator', locator: 'review-gate', quote: '250' },
    });
    const scoreArg = (db.score.create.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(scoreArg).toMatchObject({ targetType: 'trace', targetId: 'trace-9', source: 'human', name: 'approval' });
    const correction = scoreArg.correction as typeof baseResult;
    expect(correction.jobs[0]!.fields.quantity.value).toBe(250);
    expect(((await res.json()) as { scoreId: string }).scoreId).toBe('score-1');
  });

  it('resolve with no corrections (acked) keeps original result and writes an approved Score', async () => {
    const res = await resolveReq({ corrections: [], acknowledgeLowConfidence: true });
    expect(res.status).toBe(200);
    const updateData = (db.extractionReview.updateMany.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
    expect(updateData.result).toEqual(baseResult);
    expect((db.score.create.mock.calls[0]![0] as { data: unknown }).data).toMatchObject({
      value: 1,
      correction: null,
    });
  });

  it('409s when already approved', async () => {
    db = mockDb({ extractionReview: { findUnique: vi.fn(async () => ({ ...pendingRow, status: 'approved' })) } });
    expect((await resolveReq({ corrections: [], acknowledgeLowConfidence: true })).status).toBe(409);
  });

  it('409s the LOSER of a concurrent resolve race — the conditional write arbitrates, no duplicate Score (F1)', async () => {
    // Simulate the race: the pre-check still sees `pending` (both racers do),
    // but by write time another resolver already flipped the row — the
    // status-guarded updateMany matches nothing.
    db = mockDb({ extractionReview: { updateMany: vi.fn(async () => ({ count: 0 })) } });
    const res = await resolveReq({ corrections: [], acknowledgeLowConfidence: true });
    expect(res.status).toBe(409);
    expect(db.score.create).not.toHaveBeenCalled();
  });

  it('skips the Score when the session has no archived trace', async () => {
    db = mockDb({ agentTrace: { findFirst: vi.fn(async () => null) } });
    const res = await resolveReq({ corrections: [], acknowledgeLowConfidence: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { scoreId: string | null }).scoreId).toBeNull();
    expect(db.score.create).not.toHaveBeenCalled();
  });

  it('a Score write failure does not fail the decision', async () => {
    db = mockDb({ score: { create: vi.fn(async () => Promise.reject(new Error('db down'))) } });
    const res = await resolveReq({ corrections: [], acknowledgeLowConfidence: true });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { scoreId: string | null }).scoreId).toBeNull();
  });
});
