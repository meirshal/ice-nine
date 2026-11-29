import { describe, expect, it, vi } from 'vitest';

// The chat agent config builder pulls in `getDefaultWorkspace()` /
// `getShellSandbox()` from the cloudflare-shell connector, which reads
// `getCloudflareContext()` — only populated inside a real DO request. Mock
// it the same way `chat-agent.test.ts` does so importing the eval-run glue
// (which now imports `buildChatAgentConfig` + `getShellSandbox` at module
// scope) doesn't throw under plain-Node vitest.
vi.mock('../src/connectors/cloudflare-shell', () => ({
  getDefaultWorkspace: () => ({ __mock: 'workspace' }),
  getShellSandbox: (opts: { workspace: unknown; loader: unknown }) => ({
    __mock: 'sandbox',
    workspace: opts.workspace,
    loader: opts.loader,
  }),
}));

import { orderExtractionRegistration, route, run } from '../src/workflows/eval-run';
import * as orderExtraction from '../src/workflows/order-extraction';
import type { FlueContext } from '@flue/runtime';
import type { Env } from '../src/env';

// The scoring logic (scoreCase) and the full workflow harness moved to
// @ice-nine/feedback-runtime — see
// packages/feedback-runtime/tests/eval-run.test.ts. This is just a smoke
// test that agent-1's thin glue module still exports the shape Flue's
// static scan + `POST /agent/workflows/eval-run` expect, AND
// that the module wires up the real chat agent + periodic-summary workflow
// registrations without throwing at import/build time.
describe('agent-1 eval-run glue', () => {
  it('exports a route middleware and a run function', () => {
    expect(typeof route).toBe('function');
    expect(typeof run).toBe('function');
  });

  it('registers order-extraction with HYPERDRIVE stripped from the replay ctx', async () => {
    const seen: Array<Env> = [];
    const spy = vi.spyOn(orderExtraction, 'run').mockImplementation(async (ctx) => {
      seen.push(ctx.env);
      return {
        jobs: [],
        gaps: [],
        warnings: [],
        gapKeys: [],
        quotable: true,
        summary: '',
        reviewId: null,
        runDurationMs: 0,
        trigger: 'http',
      };
    });
    try {
      const env = {
        HYPERDRIVE: { connectionString: 'postgres://live' },
        LOADER: {},
        ANTHROPIC_API_KEY: 'k',
      } as unknown as Env;
      // run() consumes the workspace captured by the build hooks — arm it
      // the way the harness does before every episode.
      orderExtractionRegistration.buildSandbox({ __mock: 'ws' } as never, env);
      const ctx = {
        id: 'replay-1',
        payload: { trigger: 'http' },
        env,
        req: undefined,
        log: { info: vi.fn() },
        init: vi.fn(async () => ({ session: async () => ({ prompt: vi.fn() }) })),
      } as unknown as FlueContext<unknown, Env>;
      await orderExtractionRegistration.run(ctx);
      expect(spy).toHaveBeenCalledOnce();
      expect(seen[0]?.HYPERDRIVE).toBeUndefined();
    } finally {
      spy.mockRestore();
    }
  });

  it('order-extraction registration rebinds sandbox + tools to the supplied workspace', () => {
    const workspace = { __mock: 'replay-workspace' } as never;
    const env = { LOADER: { __mock: 'loader' }, ANTHROPIC_API_KEY: 'k' } as unknown as Env;
    const sandbox = orderExtractionRegistration.buildSandbox(workspace, env) as { workspace?: unknown };
    expect(sandbox.workspace).toBe(workspace);
    expect(orderExtractionRegistration.buildTools(workspace, env).length).toBeGreaterThan(0);
  });

  it("run() receives the isolated replay workspace captured from buildSandbox — pre-steps must not touch the eval DO's default workspace", async () => {
    const seenDeps: Array<{ workspace?: unknown } | undefined> = [];
    const spy = vi.spyOn(orderExtraction, 'run').mockImplementation(async (_ctx, deps) => {
      seenDeps.push(deps);
      return {
        jobs: [], gaps: [], warnings: [], gapKeys: [], quotable: true, summary: '',
        reviewId: null, runDurationMs: 0, trigger: 'http',
      };
    });
    try {
      const workspace = { __mock: 'isolated-replay-workspace' } as never;
      const env = { LOADER: {}, ANTHROPIC_API_KEY: 'k' } as unknown as Env;
      orderExtractionRegistration.buildSandbox(workspace, env);
      const ctx = {
        id: 'replay-2', payload: { trigger: 'http' }, env,
        req: undefined, log: { info: vi.fn() },
        init: vi.fn(async () => ({ session: async () => ({ prompt: vi.fn() }) })),
      } as unknown as FlueContext<unknown, Env>;
      await orderExtractionRegistration.run(ctx);
      expect(seenDeps[0]?.workspace).toBe(workspace);

      // The slot is CONSUMED (fresh-eyes F2): a second run() without a new
      // build call must fail loud (synchronously, before the inner run),
      // never silently reuse the previous episode's workspace.
      expect(() => orderExtractionRegistration.run(ctx)).toThrow(/no workspace captured/);
      expect(seenDeps).toHaveLength(1); // the inner run never fired again
    } finally {
      spy.mockRestore();
    }
  });
});
