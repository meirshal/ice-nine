/**
 * Smoke tests for the chat agent factory (`src/agents/chat.ts`).
 *
 * The full chat surface is owned by Flue's `flue build --target cloudflare`
 * codegen, which is NOT wired into this template yet — the DO classes in
 * `src/app.ts` are 503-returning stubs. So these tests only validate the
 * shape of the `CreatedAgent` object that `createAgent(...)` produces. That's
 * the only contract we own at the source level today.
 *
 * `CreatedAgent` shape (from `@flue/runtime/dist/types-CEfuEx4p.d.mts`):
 *
 *   interface CreatedAgent<TPayload, TEnv> {
 *     readonly __flueCreatedAgent: true;
 *     readonly initialize: (ctx: AgentCreateContext) =>
 *       AgentRuntimeConfig | Promise<AgentRuntimeConfig>;
 *   }
 *
 * Mocking note (M5):
 *   The chat agent's initializer now calls into
 *   `src/connectors/cloudflare-shell.ts`, whose `getDefaultWorkspace()` reads
 *   `getCloudflareContext()` from `@flue/runtime/cloudflare`. That context is
 *   only set inside a real DO request — calling it from Node tests throws.
 *   We `vi.mock` the connector module so the initializer can return a config
 *   with a stub sandbox object and still let us assert the full shape
 *   (including that `sandbox` is now wired, which it wasn't in M4).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/connectors/cloudflare-shell', () => ({
  getDefaultWorkspace: () => ({ __mock: 'workspace' }),
  getShellSandbox: (opts: { workspace: unknown; loader: unknown }) => ({
    __mock: 'sandbox',
    workspace: opts.workspace,
    loader: opts.loader,
  }),
}));

import chatAgent from '../src/agents/chat';
import type { Env } from '../src/env';

describe('chat agent factory', () => {
  it('default export is a CreatedAgent object', () => {
    expect(chatAgent).toBeDefined();
    expect(typeof chatAgent).toBe('object');
    // The brand marker is Flue's runtime discriminator.
    expect(
      (chatAgent as { __flueCreatedAgent?: true }).__flueCreatedAgent,
    ).toBe(true);
  });

  it('exposes an initialize() function', () => {
    expect(typeof chatAgent.initialize).toBe('function');
  });

  it('initialize() returns an AgentRuntimeConfig with the expected model + sandbox', async () => {
    // Minimal AgentCreateContext stub. The initializer reads `env.LOADER` when
    // building the sandbox, and otherwise just routes through the mocked
    // connector helpers.
    const ctx = {
      id: 'test-instance',
      env: {
        ANTHROPIC_API_KEY: 'fake-key',
        LOADER: { __mock: 'loader' } as unknown,
        // Other fields aren't read by the initializer.
      } as unknown as Env,
      payload: undefined,
    };

    const cfg = await chatAgent.initialize(ctx);
    expect(cfg).toMatchObject({
      name: 'chat',
      model: 'anthropic/claude-sonnet-4-5',
    });
    expect(typeof cfg.description).toBe('string');
    expect(cfg.description?.length ?? 0).toBeGreaterThan(0);
    // Sandbox is now wired (post-M5 — was absent in M3/M4).
    expect(cfg.sandbox).toBeDefined();
    expect((cfg.sandbox as { __mock?: string }).__mock).toBe('sandbox');
  });
});
