/**
 * Thin wrapper around `@ice-nine/common`'s structured logger so every log
 * line emitted by the agent carries `app: 'agent-1'` by default.
 */

import { logger as baseLogger, type LogMeta } from '@ice-nine/common';

type LogFn = (msg: string, meta?: LogMeta) => void;

const APP_TAG = { app: 'agent-1' } as const;

function withApp(meta?: LogMeta): LogMeta {
  return { ...APP_TAG, ...(meta ?? {}) };
}

export const logger: {
  debug: LogFn;
  info: LogFn;
  warn: LogFn;
  error: LogFn;
} = {
  debug: (msg, meta) => baseLogger.debug(msg, withApp(meta)),
  info: (msg, meta) => baseLogger.info(msg, withApp(meta)),
  warn: (msg, meta) => baseLogger.warn(msg, withApp(meta)),
  error: (msg, meta) => baseLogger.error(msg, withApp(meta)),
};
