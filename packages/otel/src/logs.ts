import { getInvocation, activeSpan } from './context';

export interface LogRecord {
  level: 'debug' | 'info' | 'warn' | 'error';
  message: string;
  attributes: Record<string, string | number | boolean>;
  traceId?: string;
  spanId?: string;
  timeMs: number;
}

export function emitLog(record: Omit<LogRecord, 'timeMs'>): void {
  const inv = getInvocation();
  if (!inv?.config.enabled) return;
  const ctx = activeSpan()?.toData().context;
  inv.buffer.addLog({
    ...record,
    traceId: record.traceId ?? ctx?.traceId,
    spanId: record.spanId ?? ctx?.spanId,
    timeMs: Date.now(),
  });
}
