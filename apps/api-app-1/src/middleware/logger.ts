/**
 * Structured request logger.
 *
 * Emits one JSON line per request with method, path, status, duration, and
 * a request id. Follows the project convention from CLAUDE.md: fixed log text
 * + variable values inside a `data` meta object.
 */

import { createMiddleware } from 'hono/factory';
import type { AppEnv } from '../env';

function newRequestId(): string {
  // crypto.randomUUID() is available in the Workers runtime.
  return crypto.randomUUID();
}

export function loggerMiddleware() {
  return createMiddleware<AppEnv>(async (c, next) => {
    const start = Date.now();
    const requestId = c.req.header('x-request-id') ?? newRequestId();
    c.set('requestId', requestId);

    let errored = false;
    try {
      await next();
    } catch (err) {
      errored = true;
      throw err;
    } finally {
      const duration = Date.now() - start;
      const status = c.res?.status ?? (errored ? 500 : 0);
      const entry = {
        timestamp: new Date().toISOString(),
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
        message: 'request handled',
        data: {
          requestId,
          method: c.req.method,
          path: c.req.path,
          status,
          durationMs: duration,
        },
      };
      const output = JSON.stringify(entry);
      if (entry.level === 'error') console.error(output);
      else if (entry.level === 'warn') console.warn(output);
      else console.log(output);
    }
  });
}
