/**
 * Structured logger with extra.data pattern.
 *
 * Usage:
 *   logger.info('User created', { data: { userId: '123', email: 'a@b.com' } });
 *   logger.error('Failed to process', { data: { orderId: '456' }, error });
 *
 * Convention: Use fixed log text strings; put variable data in the `data` object.
 * This makes logs searchable by message text while keeping structured metadata.
 */

export interface LogMeta {
  data?: Record<string, unknown>;
  error?: Error | unknown;
  [key: string]: unknown;
}

type LogLevel = 'debug' | 'info' | 'warn' | 'error';

interface Logger {
  debug(message: string, meta?: LogMeta): void;
  info(message: string, meta?: LogMeta): void;
  warn(message: string, meta?: LogMeta): void;
  error(message: string, meta?: LogMeta): void;
}

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

function getMinLevel(): LogLevel {
  const envLevel = process.env.LOG_LEVEL?.toLowerCase() as LogLevel | undefined;
  if (envLevel && envLevel in LOG_LEVELS) {
    return envLevel;
  }
  return process.env.NODE_ENV === 'production' ? 'info' : 'debug';
}

export type LogSinkRecord = Record<string, string | number | boolean>;
export type LogSink = (
  level: LogLevel,
  message: string,
  attributes: LogSinkRecord
) => void;

let logSink: LogSink | undefined;

export function registerLogSink(sink: LogSink): void {
  logSink = sink;
}

function flattenMeta(meta?: LogMeta): LogSinkRecord {
  const out: LogSinkRecord = {};
  if (meta?.data) {
    for (const [k, v] of Object.entries(meta.data)) {
      out[k] =
        typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
          ? v
          : JSON.stringify(v);
    }
  }
  if (meta?.error !== undefined) {
    const e = meta.error instanceof Error ? meta.error : new Error(String(meta.error));
    out['error.name'] = e.name;
    out['error.message'] = e.message;
    if (e.stack) out['error.stack'] = e.stack;
  }
  return out;
}

function formatError(error: unknown): Record<string, unknown> | undefined {
  if (!error) return undefined;
  if (error instanceof Error) {
    return {
      name: error.name,
      message: error.message,
      stack: error.stack,
    };
  }
  return { raw: String(error) };
}

function log(level: LogLevel, message: string, meta?: LogMeta): void {
  const minLevel = getMinLevel();
  if (LOG_LEVELS[level] < LOG_LEVELS[minLevel]) return;

  const entry: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    level,
    message,
  };

  if (meta?.data) {
    entry.data = meta.data;
  }

  if (meta?.error) {
    entry.error = formatError(meta.error);
  }

  // Include any additional top-level meta keys
  if (meta) {
    const { data: _data, error: _error, ...rest } = meta;
    if (Object.keys(rest).length > 0) {
      Object.assign(entry, rest);
    }
  }

  const output = JSON.stringify(entry);

  switch (level) {
    case 'error':
      console.error(output);
      break;
    case 'warn':
      console.warn(output);
      break;
    case 'debug':
      console.debug(output);
      break;
    default:
      console.log(output);
  }

  try {
    logSink?.(level, message, flattenMeta(meta));
  } catch {
    // never break logging
  }
}

export const logger: Logger = {
  debug: (message, meta?) => log('debug', message, meta),
  info: (message, meta?) => log('info', message, meta),
  warn: (message, meta?) => log('warn', message, meta),
  error: (message, meta?) => log('error', message, meta),
};
