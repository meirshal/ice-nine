import { AsyncLocalStorage } from 'node:async_hooks';
import type { OtelConfig } from './config';
import type { LogRecord } from './logs';
import type { MetricPoint } from './metrics';
import { formatTraceparent, newSpanContext, Span, type SpanContext, type SpanData } from './trace';

export interface TelemetryBufferLike { addSpan(s: SpanData): void; addLog(l: LogRecord): void; addMetric(m: MetricPoint): void }

export interface Invocation {
  config: OtelConfig;
  buffer: TelemetryBufferLike;
  currentSpan?: Span;
  sampled: boolean;
}

const als = new AsyncLocalStorage<Invocation>();

export function runWithInvocation<T>(inv: Invocation, fn: () => T): T {
  return als.run(inv, fn);
}

export function getInvocation(): Invocation | undefined {
  return als.getStore();
}

export function activeSpan(): Span | undefined {
  return als.getStore()?.currentSpan;
}

export interface StartSpanOpts {
  kind?: SpanData['kind'];
  attributes?: SpanData['attributes'];
  parent?: SpanContext;
}

export function startSpan(name: string, opts: StartSpanOpts = {}): Span | undefined {
  const inv = als.getStore();
  if (!inv || !inv.config.enabled || !inv.sampled) return undefined;
  const parentCtx = opts.parent ?? inv.currentSpan?.toData().context;
  const context = parentCtx
    ? { ...newSpanContext(true, parentCtx.traceId) }
    : newSpanContext(true);
  return new Span(name, opts.kind ?? 'INTERNAL', context, parentCtx?.spanId, opts.attributes ?? {}, (d) =>
    inv.buffer.addSpan(d)
  );
}

export async function withSpan<T>(
  name: string,
  opts: StartSpanOpts,
  fn: (span: Span | undefined) => Promise<T>
): Promise<T> {
  const inv = als.getStore();
  const span = startSpan(name, opts);
  if (!inv || !span) return fn(undefined);
  try {
    return await als.run({ ...inv, currentSpan: span }, () => fn(span));
  } catch (err) {
    span.recordException(err);
    throw err;
  } finally {
    span.end();
  }
}

export function currentTraceparent(): string | undefined {
  const span = activeSpan();
  return span ? formatTraceparent(span.toData().context) : undefined;
}

export function queueMeta(): { traceparent?: string; enqueuedAt: string } {
  return { traceparent: currentTraceparent(), enqueuedAt: new Date().toISOString() };
}
