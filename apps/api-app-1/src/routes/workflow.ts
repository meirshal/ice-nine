/**
 * POST /workflow/dispatch — enqueue a job onto MAIN_QUEUE.
 *
 * Mirrors the AWS template's worker dispatch flow: the API produces an
 * envelope onto the shared queue and `apps/worker-app-1` consumes + routes
 * by `type`. The envelope shape is `{ type, payload }` (see `env.ts`).
 *
 */

import { Hono } from 'hono';
import { z } from 'zod';
import { queueMeta } from '@ice-nine/otel';
import { authMiddleware } from '../middleware/auth';
import type { AppEnv } from '../env';

export const workflowRoutes = new Hono<AppEnv>();

workflowRoutes.use('/workflow/*', authMiddleware());

const DispatchSchema = z.object({
  type: z.string().min(1).optional(),
  payload: z.unknown().optional(),
});

workflowRoutes.post('/workflow/dispatch', async (c) => {
  let body: unknown = {};
  try {
    body = await c.req.json();
  } catch {
    // Allow empty body — the default sample-job has no required payload.
    body = {};
  }

  const parsed = DispatchSchema.safeParse(body);
  if (!parsed.success) {
    return c.json(
      { error: 'Validation failed', details: parsed.error.issues },
      400,
    );
  }

  const type = parsed.data.type ?? 'sample-job';
  const payload = parsed.data.payload ?? body;

  await c.env.MAIN_QUEUE.send({ type, payload, meta: queueMeta() });

  return c.json({ enqueued: true, type });
});
