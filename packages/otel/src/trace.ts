export interface SpanContext { traceId: string; spanId: string; sampled: boolean }
export interface SpanData {
  name: string;
  kind: 'SERVER' | 'CLIENT' | 'CONSUMER' | 'PRODUCER' | 'INTERNAL';
  context: SpanContext;
  parentSpanId?: string;
  startTimeMs: number;
  endTimeMs: number;
  attributes: Record<string, string | number | boolean>;
  status: 'OK' | 'ERROR' | 'UNSET';
  statusMessage?: string;
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function newSpanContext(sampled: boolean, traceId?: string): SpanContext {
  return { traceId: traceId ?? randomHex(16), spanId: randomHex(8), sampled };
}

const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

export function parseTraceparent(header: string | null | undefined): SpanContext | undefined {
  if (!header) return undefined;
  const m = TRACEPARENT.exec(header.trim());
  if (!m) return undefined;
  const [, traceId, spanId, flags] = m;
  if (!traceId || !spanId || !flags) return undefined;
  if (/^0+$/.test(traceId) || /^0+$/.test(spanId)) return undefined;
  return { traceId, spanId, sampled: (parseInt(flags, 16) & 1) === 1 };
}

export function formatTraceparent(ctx: SpanContext): string {
  return `00-${ctx.traceId}-${ctx.spanId}-${ctx.sampled ? '01' : '00'}`;
}

type OnEnd = (data: SpanData) => void;

export class Span {
  private data: SpanData;
  private ended = false;
  constructor(
    name: string,
    kind: SpanData['kind'],
    context: SpanContext,
    parentSpanId: string | undefined,
    attributes: SpanData['attributes'],
    private onEnd: OnEnd
  ) {
    this.data = {
      name, kind, context, parentSpanId,
      startTimeMs: Date.now(), endTimeMs: 0,
      attributes: { ...attributes }, status: 'UNSET',
    };
  }
  setAttribute(key: string, value: string | number | boolean): void {
    this.data.attributes[key] = value;
  }
  recordException(err: unknown): void {
    const e = err instanceof Error ? err : new Error(String(err));
    this.data.status = 'ERROR';
    this.data.statusMessage = e.message;
    this.data.attributes['error.type'] = e.name;
    this.data.attributes['error.message'] = e.message;
    if (e.stack) this.data.attributes['error.stack'] = e.stack;
  }
  end(): void {
    if (this.ended) return;
    this.ended = true;
    this.data.endTimeMs = Date.now();
    if (this.data.status === 'UNSET') this.data.status = 'OK';
    this.onEnd(this.data);
  }
  toData(): SpanData { return this.data; }
}
