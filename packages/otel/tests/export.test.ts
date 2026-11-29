import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodeLogs, encodeMetrics, encodeSpans, TelemetryBuffer } from '../src/export';
import { resolveOtelConfig } from '../src/config';
import type { SpanData } from '../src/trace';

const config = resolveOtelConfig({
  CORALOGIX_SEND_DATA_KEY: 'k', OTEL_SERVICE_NAME: 'api-app-1', INFR_ENV: 'staging',
});

const span: SpanData = {
  name: 'GET /health', kind: 'SERVER',
  context: { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), sampled: true },
  startTimeMs: 1_700_000_000_000, endTimeMs: 1_700_000_000_050,
  attributes: { 'http.response.status_code': 200 }, status: 'OK',
};

function resourceAttrs(encoded: any) {
  const attrs = encoded.resourceSpans?.[0]?.resource?.attributes
    ?? encoded.resourceLogs?.[0]?.resource?.attributes
    ?? encoded.resourceMetrics?.[0]?.resource?.attributes;
  return Object.fromEntries(attrs.map((a: any) => [a.key, a.value.stringValue]));
}

describe('OTLP encoding', () => {
  it('spans: resource attrs + nano times + kind + status', () => {
    const e: any = encodeSpans([span], config);
    expect(resourceAttrs(e)).toMatchObject({
      'service.name': 'api-app-1',
      'cx.application.name': 'ice-nine-staging',
      'cx.subsystem.name': 'api-app-1',
    });
    const s = e.resourceSpans[0].scopeSpans[0].spans[0];
    expect(s.traceId).toBe('a'.repeat(32));
    expect(s.startTimeUnixNano).toBe('1700000000000000000');
    expect(s.endTimeUnixNano).toBe('1700000000050000000');
    expect(s.kind).toBe(2); // SERVER
    expect(s.status.code).toBe(1); // OK
    expect(s.attributes).toContainEqual({
      key: 'http.response.status_code', value: { intValue: '200' },
    });
  });

  it('spans: ERROR status maps to code 2 with message', () => {
    const e: any = encodeSpans([{ ...span, status: 'ERROR', statusMessage: 'boom' }], config);
    expect(e.resourceSpans[0].scopeSpans[0].spans[0].status).toEqual({ code: 2, message: 'boom' });
  });

  it('logs: severity + body + trace correlation', () => {
    const e: any = encodeLogs(
      [{ level: 'error', message: 'it broke', attributes: { a: 1 }, traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), timeMs: 1_700_000_000_000 }],
      config
    );
    const r = e.resourceLogs[0].scopeLogs[0].logRecords[0];
    expect(r.severityNumber).toBe(17);
    expect(r.severityText).toBe('ERROR');
    expect(r.body).toEqual({ stringValue: 'it broke' });
    expect(r.traceId).toBe('a'.repeat(32));
  });

  it('metrics: gauge data points', () => {
    const e: any = encodeMetrics(
      [{ name: 'queue.backlog.messages', value: 3, attributes: { 'queue.name': 'q' }, timeMs: 1_700_000_000_000 }],
      config
    );
    const m = e.resourceMetrics[0].scopeMetrics[0].metrics[0];
    expect(m.name).toBe('queue.backlog.messages');
    expect(m.gauge.dataPoints[0].asDouble).toBe(3);
  });
});

describe('TelemetryBuffer.flush', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('posts only non-empty signals with auth header', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response('{}', { status: 200 });
    }));
    const buf = new TelemetryBuffer(config);
    buf.addSpan(span);
    await buf.flush();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://ingress.eu2.coralogix.com/v1/traces');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer k');
    expect((calls[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('never throws on network failure and clears after flush', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('net down'); }));
    const buf = new TelemetryBuffer(config);
    buf.addSpan(span);
    await expect(buf.flush()).resolves.toBeUndefined();
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}')));
    await buf.flush();
    expect(fetch).not.toHaveBeenCalled(); // buffer already cleared
  });
});
