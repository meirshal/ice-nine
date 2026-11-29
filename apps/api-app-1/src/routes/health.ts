/**
 * Liveness endpoint. No auth — used by uptime probes and CF health checks.
 */

import { Hono } from 'hono';
import type { AppEnv } from '../env';

export const healthRoutes = new Hono<AppEnv>();

healthRoutes.get('/health', (c) => {
  return c.json({
    status: 'ok',
    env: c.env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});
