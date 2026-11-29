/**
 * POST /support/llm — placeholder for the LLM-backed support endpoint.
 *
 * TODO(cf-port): wire to the real LLM integration once chosen (Workers AI,
 * Anthropic direct, etc.). For now returns the stub response from
 * `src/llm.ts` so the API surface area is documented and integration-testable.
 */

import { Hono } from 'hono';
import { authMiddleware } from '../middleware/auth';
import { invokeLlm } from '../llm';
import type { AppEnv } from '../env';

export const supportRoutes = new Hono<AppEnv>();

supportRoutes.use('/support/*', authMiddleware());

supportRoutes.post('/support/llm', async (c) => {
  let body: { prompt?: string; meta?: Record<string, unknown> } = {};
  try {
    body = (await c.req.json()) as typeof body;
  } catch {
    body = {};
  }

  const result = await invokeLlm(c.env, {
    prompt: body.prompt ?? '',
    meta: body.meta,
  });

  return c.json({ stub: true, ...result });
});
