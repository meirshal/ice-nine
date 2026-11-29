/**
 * Smoke tests for the periodic-summary workflow module
 * (`src/workflows/periodic-summary.ts`).
 *
 * Like the chat-agent smoke test, this validates exports + a minimal
 * end-to-end `run()` execution against a stubbed `FlueContext`. The DO classes
 * in `src/app.ts` are still 503 stubs (real implementations land when the
 * build switches to `flue build --target cloudflare`), so the real runtime
 * path isn't exercised here — we mock `ctx.init()` to return a harness whose
 * `session.prompt()` resolves to a synthetic `PromptResponse`.
 */
import { describe, expect, it } from 'vitest';
import { run, route } from '../src/workflows/periodic-summary';
import type {
  PeriodicSummaryInput,
  PeriodicSummaryOutput,
} from '../src/workflows/periodic-summary';
import type { FlueContext } from '@flue/runtime';
import type { Env } from '../src/env';

/**
 * Build a `FlueContext`-shaped stub that satisfies what `run()` actually
 * touches: `id`, `payload`, `log.info`, and `init(agent)` whose returned
 * harness exposes `session()` whose returned session exposes `prompt()` that
 * resolves to a `PromptResponse`-shaped object.
 *
 * `as unknown as FlueContext` is necessary because the real interface has
 * many fields we don't stub (subagents, sessions registry, fs, shell, ...);
 * `run()` reads none of them, so the cast is safe at the unit-test layer.
 */
function makeCtx(
  input: PeriodicSummaryInput,
  replyText = 'mock summary text',
): FlueContext<PeriodicSummaryInput, Env> {
  const promptResponse = {
    text: replyText,
    usage: {
      input: 10,
      output: 5,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 15,
      cost: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        total: 0,
      },
    },
    model: { provider: 'mock', id: 'mock-model' },
  };

  const session = {
    prompt: async (_text: string) => promptResponse,
  };

  const harness = {
    session: async (_name?: string) => session,
  };

  const log = {
    info: () => undefined,
    warn: () => undefined,
    error: () => undefined,
  };

  const ctx = {
    id: 'wf-test',
    payload: input,
    env: {
      ANTHROPIC_API_KEY: 'fake',
      LOADER: {} as unknown,
    } as unknown as Env,
    req: undefined,
    log,
    init: async (_agent: unknown) => harness,
  };

  return ctx as unknown as FlueContext<PeriodicSummaryInput, Env>;
}

describe('periodic-summary workflow exports', () => {
  it('exports a route handler (function)', () => {
    expect(typeof route).toBe('function');
  });

  it('exports an async run() handler', () => {
    expect(typeof run).toBe('function');
  });
});

describe('periodic-summary run()', () => {
  it('returns the expected shape for a cron-triggered run', async () => {
    const ctx = makeCtx({ trigger: 'cron', payload: { source: 'scheduler' } });
    const out: PeriodicSummaryOutput = await run(ctx);
    expect(out.trigger).toBe('cron');
    expect(out.result).toBe('mock summary text');
    expect(typeof out.runDurationMs).toBe('number');
    expect(out.runDurationMs).toBeGreaterThanOrEqual(0);
  });

  it('returns the expected shape for an http-triggered run', async () => {
    const ctx = makeCtx(
      { trigger: 'http', payload: { adhoc: true } },
      'one-off summary',
    );
    const out = await run(ctx);
    expect(out.trigger).toBe('http');
    expect(out.result).toBe('one-off summary');
  });

  it('defaults to http trigger when payload is absent', async () => {
    // Build a ctx where payload is missing entirely (run() defaults to
    // `{ trigger: 'http' }` in that case).
    const ctx = makeCtx({ trigger: 'http' });
    // Override payload to undefined by re-casting.
    const ctxNoPayload = {
      ...(ctx as unknown as Record<string, unknown>),
      payload: undefined,
    } as unknown as FlueContext<PeriodicSummaryInput, Env>;
    const out = await run(ctxNoPayload);
    expect(out.trigger).toBe('http');
  });
});
