/**
 * Human review gate endpoints. The order-extraction workflow parks
 * its output as a PENDING ExtractionReview; these endpoints are how the
 * operator's decision comes back. Corrections are fuel: every resolve writes
 * a feedback-loop `Score` annotation (buildAnnotation) against the run's archived
 * trace, so an edit in the gate is immediately visible in evals-console and
 * promotable into a golden dataset ("capture is a side effect of the
 * operator's normal work").
 *
 * Gate semantics enforced HERE, not just in the UI:
 *   - low-confidence fields must be edited or explicitly acknowledged
 *     (`acknowledgeLowConfidence: true`) or resolve is rejected with the
 *     unresolved list;
 *   - on approve, corrected values are written back INTO `result` with
 *     operator provenance (confidence 1, citation doc "operator") so the
 *     approved row is the single source of truth; the raw per-field edits
 *     stay on `corrections` as the audit trail.
 *
 * DB access is per-request (`withDb`) with bounded timeouts; failures return
 * structured 503s instead of hanging the request (Neon cold start after
 * scale-to-zero — live-caught failure class).
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { buildAnnotation } from '@ice-nine/feedback';
import { authMiddleware } from '../middleware/auth';
import { withDb } from '../db';
import {
  applyCorrections,
  lowConfidenceUnresolved,
  type Correction,
  type ExtractionResultShape,
} from '../lib/apply-corrections';
import type { AppEnv } from '../env';

export const reviewRoutes = new Hono<AppEnv>();

reviewRoutes.use('/reviews', authMiddleware());
reviewRoutes.use('/reviews/*', authMiddleware());

function dbErrorResponse(c: Context<AppEnv>, err: unknown) {
  // The real reason (pg/Prisma internals — can include hosts, table names)
  // goes to the server log ONLY; the client gets a generic retryable body
  // (fresh-eyes Q3, flagged independently by both review rounds).
  console.warn(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'warn',
      message: 'reviews db error',
      data: { reason: err instanceof Error ? err.message : String(err) },
    }),
  );
  return c.json({ error: 'database temporarily unavailable', retryable: true }, 503);
}

reviewRoutes.get('/reviews', async (c) => {
  const status = c.req.query('status') === 'approved' ? 'approved' : 'pending';
  let rows;
  try {
    rows = await withDb(c.env, (db) =>
      db.extractionReview.findMany({
        where: { status },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    );
  } catch (err) {
    return dbErrorResponse(c, err);
  }
  return c.json({
    reviews: rows.map((r) => {
      const result = r.result as ExtractionResultShape & {
        gaps?: unknown[];
        warnings?: unknown[];
        quotable?: boolean;
        summary?: string;
      };
      return {
        id: r.id,
        runId: r.runId,
        status: r.status,
        createdAt: r.createdAt,
        decidedBy: r.decidedBy,
        decidedAt: r.decidedAt,
        summary: result.summary ?? '',
        quotable: result.quotable ?? false,
        jobCount: result.jobs?.length ?? 0,
        gapCount: result.gaps?.length ?? 0,
        warningCount: result.warnings?.length ?? 0,
      };
    }),
  });
});

reviewRoutes.get('/reviews/:id', async (c) => {
  let row;
  try {
    row = await withDb(c.env, (db) =>
      db.extractionReview.findUnique({ where: { id: c.req.param('id') } }),
    );
  } catch (err) {
    return dbErrorResponse(c, err);
  }
  if (!row) return c.json({ error: 'not found' }, 404);
  return c.json(row);
});

reviewRoutes.post('/reviews/:id/resolve', async (c) => {
  const id = c.req.param('id');
  let row;
  try {
    row = await withDb(c.env, (db) => db.extractionReview.findUnique({ where: { id } }));
  } catch (err) {
    return dbErrorResponse(c, err);
  }
  if (!row) return c.json({ error: 'not found' }, 404);
  if (row.status === 'approved') return c.json({ error: 'already approved' }, 409);

  let body: {
    corrections?: Correction[];
    acknowledgeLowConfidence?: boolean;
    comment?: string;
  } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    body = {};
  }
  const corrections = Array.isArray(body.corrections) ? body.corrections : [];
  const original = row.result as unknown as ExtractionResultShape;

  // The gate, enforced at the trust boundary: unedited low-confidence fields
  // require an explicit acknowledgment, or the resolve is rejected with the
  // list the operator still owes a decision on.
  const unresolved = lowConfidenceUnresolved(original, corrections);
  if (unresolved.length > 0 && body.acknowledgeLowConfidence !== true) {
    return c.json(
      { error: 'low-confidence fields require acknowledgment or edits', unresolved },
      400,
    );
  }

  const decidedBy = c.var.user?.email ?? 'unknown';
  const edited = corrections.length > 0;
  const corrected = edited ? applyCorrections(original, corrections) : original;

  // Approve + annotate in ONE per-request client. The write is CONDITIONAL
  // on the row still being pending (fresh-eyes F1): the earlier 409 check is
  // advisory only — two concurrent resolves both pass it, and an unguarded
  // update would let both "win", each minting a duplicate Score (duplicate
  // labeled data in the eval loop). updateMany with the status in the WHERE
  // makes the database arbitrate: exactly one resolver flips the row, the
  // loser sees count === 0 and gets the same 409 as a late arrival.
  let outcome;
  try {
    outcome = await withDb(c.env, async (db) => {
      const { count } = await db.extractionReview.updateMany({
        where: { id: row.id, status: 'pending' },
        data: {
          status: 'approved',
          // Approved `result` is the corrected, operator-provenance version —
          // the single source of truth; `corrections` keeps the audit trail.
          result: corrected as never,
          corrections: edited ? (corrections as never) : undefined,
          decidedBy,
          decidedAt: new Date(),
        },
      });
      if (count === 0) return { raced: true as const };
      const review = await db.extractionReview.findUnique({ where: { id: row.id } });

      // Feedback-loop annotation path: target the run's latest archived turn. The
      // archive keys workflow sessions by runId; when capture was off there
      // is no trace — the review still resolves, we just get no labeled
      // datum. Never hold the decision hostage to the score write.
      let scoreId: string | null = null;
      if (row.sourceSessionId) {
        try {
          const trace = await db.agentTrace.findFirst({
            where: { sessionId: row.sourceSessionId },
            orderBy: { createdAt: 'desc' }, // never `index` — repo doctrine
          });
          if (trace) {
            const score = await db.score.create({
              data: buildAnnotation({
                traceId: trace.id,
                action: edited ? 'edited' : 'approved',
                correction: edited ? corrected : undefined,
                comment: body.comment,
                decidedBy,
              }) as never,
            });
            scoreId = score.id;
          }
        } catch (err) {
          console.warn(
            JSON.stringify({
              timestamp: new Date().toISOString(),
              level: 'warn',
              message: 'review resolve: score write failed',
              data: { reviewId: id, reason: err instanceof Error ? err.message : String(err) },
            }),
          );
        }
      }
      return { raced: false as const, review, scoreId };
    });
  } catch (err) {
    return dbErrorResponse(c, err);
  }

  if (outcome.raced) return c.json({ error: 'already approved' }, 409);
  return c.json({ review: outcome.review, scoreId: outcome.scoreId });
});
