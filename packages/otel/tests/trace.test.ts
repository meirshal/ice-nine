import { describe, expect, it } from 'vitest';
import {
  formatTraceparent, newSpanContext, parseTraceparent,
} from '../src/trace';
import {
  activeSpan, currentTraceparent, getInvocation, queueMeta,
  runWithInvocation, startSpan, withSpan, type Invocation,
} from '../src/context';
import type { SpanData } from '../src/trace';
import { resolveOtelConfig } from '../src/config';

function testInvocation(): { inv: Invocation; spans: SpanData[] } {
  const spans: SpanData[] = [];
  const config = resolveOtelConfig({
    CORALOGIX_SEND_DATA_KEY: 'k', OTEL_SERVICE_NAME: 's', INFR_ENV: 'dev',
  });
  return { inv: { config, buffer: { addSpan: (s: SpanData) => spans.push(s) } as never, sampled: true }, spans };
}

describe('traceparent', () => {
  it('round-trips', () => {
    const ctx = newSpanContext(true);
    expect(ctx.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(ctx.spanId).toMatch(/^[0-9a-f]{16}$/);
    const parsed = parseTraceparent(formatTraceparent(ctx));
    expect(parsed).toEqual(ctx);
  });
  it('rejects malformed headers', () => {
    expect(parseTraceparent(null)).toBeUndefined();
    expect(parseTraceparent('garbage')).toBeUndefined();
    expect(parseTraceparent('00-abc-def-01')).toBeUndefined();
    expect(parseTraceparent('00-00000000000000000000000000000000-0000000000000000-01')).toBeUndefined();
  });
});

describe('spans + context', () => {
  it('no invocation → startSpan returns undefined, withSpan still runs fn', async () => {
    expect(getInvocation()).toBeUndefined();
    expect(startSpan('x')).toBeUndefined();
    expect(await withSpan('x', {}, async (s) => (s === undefined ? 'ran' : 'span?'))).toBe('ran');
    expect(currentTraceparent()).toBeUndefined();
  });

  it('nests spans, records to buffer, propagates traceparent', async () => {
    const { inv, spans } = testInvocation();
    await runWithInvocation(inv, async () => {
      await withSpan('parent', { kind: 'SERVER' }, async (parent) => {
        expect(activeSpan()).toBe(parent);
        const tp = currentTraceparent()!;
        await withSpan('child', {}, async (child) => {
          expect(child!.toData().parentSpanId).toBe(parent!.toData().context.spanId);
          expect(child!.toData().context.traceId).toBe(parent!.toData().context.traceId);
        });
        expect(parseTraceparent(tp)!.spanId).toBe(parent!.toData().context.spanId);
      });
    });
    expect(spans.map((s) => s.name)).toEqual(['child', 'parent']);
    expect(spans[1]!.endTimeMs).toBeGreaterThanOrEqual(spans[1]!.startTimeMs);
  });

  it('remote parent via opts.parent', async () => {
    const { inv, spans } = testInvocation();
    const remote = newSpanContext(true);
    await runWithInvocation(inv, async () => {
      await withSpan('consumer', { kind: 'CONSUMER', parent: remote }, async () => {});
    });
    expect(spans[0]!.context.traceId).toBe(remote.traceId);
    expect(spans[0]!.parentSpanId).toBe(remote.spanId);
  });

  it('withSpan records exceptions and rethrows', async () => {
    const { inv, spans } = testInvocation();
    await expect(
      runWithInvocation(inv, () => withSpan('boom', {}, async () => { throw new Error('nope'); }))
    ).rejects.toThrow('nope');
    expect(spans[0]!.status).toBe('ERROR');
    expect(spans[0]!.attributes['error.message']).toBe('nope');
  });

  it('queueMeta carries traceparent inside a span, and enqueuedAt always', async () => {
    const { inv } = testInvocation();
    await runWithInvocation(inv, async () => {
      await withSpan('p', {}, async () => {
        const meta = queueMeta();
        expect(meta.traceparent).toBeDefined();
        expect(new Date(meta.enqueuedAt).getTime()).not.toBeNaN();
      });
    });
    expect(queueMeta().traceparent).toBeUndefined();
  });
});
