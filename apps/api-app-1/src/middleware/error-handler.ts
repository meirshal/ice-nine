/**
 * Centralized error handler.
 *
 * Logs the error with the request id surfaced by the logger middleware and
 * returns a sanitized JSON response so internal details don't leak to clients
 * in production.
 */

import type { Context } from 'hono';
import type { HTTPException } from 'hono/http-exception';
import { activeSpan } from '@ice-nine/otel';
import type { AppEnv } from '../env';

type AnyError = Error | HTTPException | unknown;

function isHttpException(err: AnyError): err is HTTPException {
  return (
    typeof err === 'object' &&
    err !== null &&
    'getResponse' in err &&
    typeof (err as { getResponse: unknown }).getResponse === 'function'
  );
}

export function errorHandler(err: AnyError, c: Context<AppEnv>) {
  const requestId = c.get('requestId') ?? 'unknown';

  activeSpan()?.recordException(err);

  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: 'unhandled error',
      data: {
        requestId,
        method: c.req.method,
        path: c.req.path,
      },
      error:
        err instanceof Error
          ? { name: err.name, message: err.message, stack: err.stack }
          : { raw: String(err) },
    }),
  );

  // HTTPException → preserve the intended status and body.
  if (isHttpException(err)) {
    return err.getResponse();
  }

  const isProd = c.env.NODE_ENV === 'production';
  const message = err instanceof Error ? err.message : 'Internal Server Error';

  return c.json(
    {
      error: 'Internal Server Error',
      requestId,
      ...(isProd ? {} : { message }),
    },
    500,
  );
}
