/**
 * DEVIATION from the task brief: imports `PrismaClient` from `@prisma/client`
 * directly instead of via `@ice-nine/database`. `@ice-nine/database`'s
 * built `dist/index.js` uses extensionless relative imports (`from
 * './client'`) which fail Node's strict ESM resolution when run un-bundled —
 * this server runs via `tsx` (plain Node), not a Vite/wrangler bundler. Same
 * issue documented in Task 5 (`packages/dev-tools/src/commands/evals-seed.ts`)
 * and confirmed here again. `@ice-nine/database` was not added as a
 * dependency of this app.
 */
import { Hono } from 'hono';
import { PrismaClient, Prisma } from '@prisma/client';
import { buildAnnotation, type FreezeEpisodeTrace } from '@ice-nine/feedback';
import { buildReport } from './report';
import { buildPromoteResponse, findTriggerPromptGroup, PromoteError } from './promote';

const prisma = new PrismaClient();
export const api = new Hono();

/**
 * DNS-rebinding guard (fresh-review finding). Binding to 127.0.0.1 keeps
 * remote hosts out, but any web page the engineer visits can rebind its own
 * domain to 127.0.0.1 and reach this unauthenticated read/write API from
 * their browser — the ONE signal that survives rebinding is the Host header
 * (it stays the attacker's domain). Allow only genuinely-local hosts: the
 * API's own (direct curl / same-origin) and the Vite dev server's (its
 * `/api` proxy forwards the browser's original Host).
 */
const ALLOWED_HOSTS = new Set([
  'localhost:4400', '127.0.0.1:4400', '[::1]:4400',
  'localhost:4401', '127.0.0.1:4401', '[::1]:4401',
]);
/** Browser origins that may make cross-origin-looking requests: the Vite
 * dev server (SPA origin) and the API's own origin. */
const ALLOWED_ORIGINS = new Set([
  'http://localhost:4400', 'http://127.0.0.1:4400',
  'http://localhost:4401', 'http://127.0.0.1:4401',
]);
api.use('*', async (c, next) => {
  const host = c.req.header('host')?.toLowerCase();
  if (!host || !ALLOWED_HOSTS.has(host)) {
    return c.json({ error: `forbidden host: ${host ?? '(none)'}` }, 403);
  }
  // Plain-CSRF guard (fresh-review round 2): in a cross-site
  // `fetch('http://127.0.0.1:4400/...', { mode: 'no-cors' })` the Host
  // header IS legitimately local — the rebinding-only Host check passes.
  // The signals that survive are Sec-Fetch-Site (any modern browser) and
  // Origin (browsers send it on cross-origin + non-GET requests). Non-browser
  // clients (curl, tests) send neither and pass through.
  const site = c.req.header('sec-fetch-site')?.toLowerCase();
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') {
    return c.json({ error: `forbidden cross-site request (sec-fetch-site: ${site})` }, 403);
  }
  // Note: `Origin: null` (sandboxed iframes) is REJECTED — the legitimate
  // SPA and curl never send it, and it's a classic CSRF bypass shape.
  const origin = c.req.header('origin')?.toLowerCase();
  if (origin && !ALLOWED_ORIGINS.has(origin)) {
    return c.json({ error: `forbidden origin: ${origin}` }, 403);
  }
  return next();
});

const runInclude = {
  results: { include: { item: { include: { dataset: true } } } },
} as const;

async function withScores<T extends { id: string }>(results: T[]) {
  if (results.length === 0) return [] as Array<T & { scores: Array<{ id: string; targetId: string; name: string; value: number; comment: string | null }> }>;
  const scores = await prisma.score.findMany({
    where: { targetType: 'evalResult', targetId: { in: results.map((r) => r.id) } },
  });
  return results.map((r) => ({ ...r, scores: scores.filter((s) => s.targetId === r.id) }));
}

api.get('/api/report', async (c) => {
  const runs = await prisma.evalRun.findMany({
    where: { completedAt: { not: null } },
    orderBy: { startedAt: 'desc' },
    take: 12,
    include: runInclude,
    // Single SQL join instead of one round trip per include level — this
    // server crosses the WAN to Neon, so round trips dominate.
    relationLoadStrategy: 'join',
  });
  // ONE score query for every result across all runs — the previous
  // per-run withScores() fan-out cost a DB round trip per run, which adds
  // up fast against a remote Neon endpoint (~200ms RTT each).
  const allResults = runs.flatMap((r) => r.results);
  const scored = await withScores(allResults);
  const scoresByResult = new Map(scored.map((r) => [r.id, r.scores]));
  const withS = runs.map((r) => ({
    ...r,
    results: r.results.map((res) => ({ ...res, scores: scoresByResult.get(res.id) ?? [] })),
  }));
  return c.json(buildReport(withS as never));
});

/**
 * Run header + per-tier totals. Results are NOT included — the UI fetches
 * golden and production separately via `/api/runs/:id/results?tier=…` so
 * each list can page independently ("load more").
 */
api.get('/api/runs/:id', async (c) => {
  const id = c.req.param('id');
  const run = await prisma.evalRun.findUnique({
    where: { id },
    select: { id: true, trigger: true, gitRef: true, startedAt: true, completedAt: true },
  });
  if (!run) return c.json({ error: 'not found' }, 404);

  const [goldenTotal, productionTotal] = await Promise.all([
    prisma.evalResult.count({ where: { evalRunId: id, item: { dataset: { tier: 'golden' } } } }),
    prisma.evalResult.count({ where: { evalRunId: id, item: { dataset: { tier: 'production' } } } }),
  ]);

  return c.json({
    ...run,
    tiers: {
      golden: { total: goldenTotal },
      production: { total: productionTotal },
    },
  });
});

/**
 * Paginated results for one tier of a run. Worst-quality first within the
 * tier. `offset`/`limit` (defaults 0/20, max limit 100).
 */
api.get('/api/runs/:id/results', async (c) => {
  const id = c.req.param('id');
  const tier = c.req.query('tier');
  if (tier !== 'golden' && tier !== 'production') {
    return c.json({ error: 'query "tier" must be "golden" or "production"' }, 400);
  }
  const limitRaw = Number(c.req.query('limit') ?? 20);
  const offsetRaw = Number(c.req.query('offset') ?? 0);
  const limit = Number.isFinite(limitRaw) ? Math.min(Math.max(Math.trunc(limitRaw), 1), 100) : 20;
  const offset = Number.isFinite(offsetRaw) ? Math.max(Math.trunc(offsetRaw), 0) : 0;

  const runExists = await prisma.evalRun.findUnique({ where: { id }, select: { id: true } });
  if (!runExists) return c.json({ error: 'not found' }, 404);

  const rows = await prisma.evalResult.findMany({
    where: { evalRunId: id, item: { dataset: { tier } } },
    include: { item: { include: { dataset: true } } },
    relationLoadStrategy: 'join',
  });
  const scored = await withScores(rows);
  scored.sort(
    (a, b) =>
      (a.scores.find((s) => s.name === 'quality')?.value ?? 0) -
      (b.scores.find((s) => s.name === 'quality')?.value ?? 0),
  );
  const total = scored.length;
  const results = scored.slice(offset, offset + limit);
  const nextOffset = offset + limit < total ? offset + limit : null;
  return c.json({ tier, total, offset, limit, nextOffset, results });
});

api.get('/api/sessions', async (c) => {
  const agent = c.req.query('agent');
  const cursor = c.req.query('cursor');
  const sessions = await prisma.agentSession.findMany({
    where: {
      ...(agent ? { agentName: agent } : {}),
      ...(cursor ? { lastEventAt: { lt: new Date(cursor) } } : {}),
    },
    orderBy: { lastEventAt: 'desc' },
    take: 50,
  });
  const last = sessions[sessions.length - 1];
  const nextCursor = sessions.length === 50 && last ? last.lastEventAt.toISOString() : null;
  return c.json({ sessions, nextCursor });
});

api.get('/api/sessions/:id', async (c) => {
  const session = await prisma.agentSession.findUnique({
    where: { id: c.req.param('id') },
    // NOTE: order by createdAt, not index — index is best-effort only
    // (see packages/database schema comments / Task 4 report).
    include: { traces: { orderBy: { createdAt: 'asc' } } },
    relationLoadStrategy: 'join',
  });
  if (!session) return c.json({ error: 'not found' }, 404);
  const annotations = await prisma.score.findMany({
    where: { targetType: 'trace', targetId: { in: session.traces.map((t) => t.id) } },
  });
  return c.json({ ...session, annotations });
});

api.post('/api/traces/:id/annotate', async (c) => {
  const body = await c.req.json<{ action: 'approved' | 'edited' | 'rejected'; correction?: unknown; comment?: string; decidedBy: string }>();
  const score = buildAnnotation({ traceId: c.req.param('id'), ...body });
  return c.json(await prisma.score.create({ data: score as never }));
});

/**
 * Full-episode promote. Loads the trigger trace + its
 * session (kind determines chat vs. workflow episode), ALL the session's
 * traces up to and including the trigger trace (ordered by createdAt — the
 * `history` a chat episode reassembles from), the latest correction-bearing
 * Score, and — for chat only — the sibling `WorkspaceSnapshot` recorded at
 * the latest turn strictly BEFORE the trigger prompt-group's first row
 * (T-1 semantics). Delegates the pure freeze logic to `buildPromoteResponse`
 * (`./promote.ts`), which also produces the response `warnings` (missing
 * T-1 snapshot; trigger group ends mid tool-loop).
 */
api.post('/api/traces/:id/promote', async (c) => {
  const { datasetName } = await c.req.json<{ datasetName: string }>();
  const trace = await prisma.agentTrace.findUnique({ where: { id: c.req.param('id') }, include: { session: true } });
  if (!trace) return c.json({ error: 'not found' }, 404);

  // Load the WHOLE session, not `createdAt <= trigger` (fresh-review
  // finding): the trigger row can be the FIRST row of a multi-row tool
  // loop, whose later rows — including the final answer — come after it.
  // A time-capped window silently defeated freezeEpisode's "expected =
  // last row of the trigger's prompt group" semantics, freezing a mid-loop
  // toolCall turn as `expected` forever. findTriggerPromptGroup +
  // freezeEpisode ignore rows after the trigger's group, so over-loading
  // is safe; under-loading is not.
  const traceRows = await prisma.agentTrace.findMany({
    where: { sessionId: trace.sessionId },
    orderBy: { createdAt: 'asc' },
  });
  const traces = traceRows as unknown as FreezeEpisodeTrace[];

  const annotation = await prisma.score.findFirst({
    where: { targetType: 'trace', targetId: trace.id, correction: { not: Prisma.DbNull } },
    orderBy: { createdAt: 'desc' },
  });

  let snapshot: { files: Record<string, unknown>; totalBytes: number; truncated: boolean } | null = null;
  if (trace.session.kind === 'chat') {
    const triggerGroup = findTriggerPromptGroup(traces, trace.id);
    const groupFirstRow = triggerGroup?.rows[0];
    if (groupFirstRow) {
      const row = await prisma.workspaceSnapshot.findFirst({
        where: { sessionId: trace.sessionId, createdAt: { lt: groupFirstRow.createdAt } },
        orderBy: { createdAt: 'desc' },
      });
      if (row) {
        snapshot = { files: row.files as Record<string, unknown>, totalBytes: row.totalBytes, truncated: row.truncated };
      }
    }
  } else {
    // Workflow: earliest snapshot for the session as best-effort starting
    // seed (post-first-turn ≈ hydrated start for read-only tools).
    const row = await prisma.workspaceSnapshot.findFirst({
      where: { sessionId: trace.sessionId },
      orderBy: { createdAt: 'asc' },
    });
    if (row) {
      snapshot = { files: row.files as Record<string, unknown>, totalBytes: row.totalBytes, truncated: row.truncated };
    }
  }

  let built: ReturnType<typeof buildPromoteResponse>;
  try {
    built = buildPromoteResponse({
      triggerTraceId: trace.id,
      session: { agentName: trace.session.agentName, kind: trace.session.kind, payload: trace.session.payload },
      traces,
      correction: annotation?.correction ?? null,
      snapshot: snapshot as never,
    });
  } catch (err) {
    if (err instanceof PromoteError) return c.json({ error: err.message }, err.status as 422);
    throw err;
  }

  const dataset = await prisma.dataset.upsert({
    where: { agentName_tier_name: { agentName: trace.session.agentName, tier: 'production', name: datasetName } },
    create: { agentName: trace.session.agentName, tier: 'production', name: datasetName },
    update: {},
  });
  const item = await prisma.datasetItem.create({
    data: {
      datasetId: dataset.id,
      sourceTraceId: trace.id,
      input: built.frozen.input as never,
      expected: built.frozen.expected as never,
      scoringMode: built.frozen.scoringMode,
    },
  });

  return c.json({ itemId: item.id, warnings: built.warnings });
});
