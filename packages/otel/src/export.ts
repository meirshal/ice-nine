import type { OtelConfig } from './config';
import type { SpanData } from './trace';
import type { LogRecord } from './logs';
import type { MetricPoint } from './metrics';

type AttrValue = string | number | boolean;

function otlpValue(v: AttrValue) {
  if (typeof v === 'string') return { stringValue: v };
  if (typeof v === 'boolean') return { boolValue: v };
  return Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v };
}

function otlpAttrs(attrs: Record<string, AttrValue>) {
  return Object.entries(attrs).map(([key, value]) => ({ key, value: otlpValue(value) }));
}

function nanos(ms: number): string {
  return `${ms}000000`;
}

function resource(config: OtelConfig) {
  return {
    attributes: otlpAttrs({
      'service.name': config.subsystem,
      'cx.application.name': config.application,
      'cx.subsystem.name': config.subsystem,
    }),
  };
}

const scope = { name: '@ice-nine/otel', version: '0.1.0' };

const SPAN_KIND: Record<SpanData['kind'], number> = {
  INTERNAL: 1, SERVER: 2, CLIENT: 3, PRODUCER: 4, CONSUMER: 5,
};

export function encodeSpans(spans: SpanData[], config: OtelConfig): unknown {
  return {
    resourceSpans: [{
      resource: resource(config),
      scopeSpans: [{
        scope,
        spans: spans.map((s) => ({
          traceId: s.context.traceId,
          spanId: s.context.spanId,
          parentSpanId: s.parentSpanId ?? '',
          name: s.name,
          kind: SPAN_KIND[s.kind],
          startTimeUnixNano: nanos(s.startTimeMs),
          endTimeUnixNano: nanos(s.endTimeMs),
          attributes: otlpAttrs(s.attributes),
          status: s.status === 'ERROR'
            ? { code: 2, message: s.statusMessage ?? '' }
            : { code: s.status === 'OK' ? 1 : 0 },
        })),
      }],
    }],
  };
}

const SEVERITY: Record<LogRecord['level'], [number, string]> = {
  debug: [5, 'DEBUG'], info: [9, 'INFO'], warn: [13, 'WARN'], error: [17, 'ERROR'],
};

export function encodeLogs(logs: LogRecord[], config: OtelConfig): unknown {
  return {
    resourceLogs: [{
      resource: resource(config),
      scopeLogs: [{
        scope,
        logRecords: logs.map((l) => ({
          timeUnixNano: nanos(l.timeMs),
          severityNumber: SEVERITY[l.level][0],
          severityText: SEVERITY[l.level][1],
          body: { stringValue: l.message },
          attributes: otlpAttrs(l.attributes),
          ...(l.traceId ? { traceId: l.traceId } : {}),
          ...(l.spanId ? { spanId: l.spanId } : {}),
        })),
      }],
    }],
  };
}

export function encodeMetrics(points: MetricPoint[], config: OtelConfig): unknown {
  return {
    resourceMetrics: [{
      resource: resource(config),
      scopeMetrics: [{
        scope,
        metrics: points.map((p) => ({
          name: p.name,
          gauge: {
            dataPoints: [{
              asDouble: p.value,
              timeUnixNano: nanos(p.timeMs),
              attributes: otlpAttrs(p.attributes),
            }],
          },
        })),
      }],
    }],
  };
}

export class TelemetryBuffer {
  private spans: SpanData[] = [];
  private logs: LogRecord[] = [];
  private metrics: MetricPoint[] = [];
  constructor(private config: OtelConfig) {}
  addSpan(s: SpanData): void { this.spans.push(s); }
  addLog(l: LogRecord): void { this.logs.push(l); }
  addMetric(m: MetricPoint): void { this.metrics.push(m); }

  async flush(): Promise<void> {
    const jobs: Array<[string, unknown]> = [];
    if (this.spans.length) jobs.push(['/v1/traces', encodeSpans(this.spans, this.config)]);
    if (this.logs.length) jobs.push(['/v1/logs', encodeLogs(this.logs, this.config)]);
    if (this.metrics.length) jobs.push(['/v1/metrics', encodeMetrics(this.metrics, this.config)]);
    this.spans = []; this.logs = []; this.metrics = [];
    await Promise.all(jobs.map(async ([path, body]) => {
      try {
        const res = await fetch(`${this.config.endpoint}${path}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${this.config.apiKey}`,
          },
          body: JSON.stringify(body),
        });
        if (!res.ok) {
          console.warn(JSON.stringify({ level: 'warn', message: 'otel export failed', data: { path, status: res.status } }));
        }
      } catch (err) {
        console.warn(JSON.stringify({ level: 'warn', message: 'otel export error', data: { path, error: String(err) } }));
      }
    }));
  }
}
