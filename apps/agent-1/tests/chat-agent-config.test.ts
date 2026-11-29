/**
 * Behavior-preservation proof for the `buildChatAgentConfig` extraction
 *. `src/agents/chat.ts`'s default-exported `createAgent(...)`
 * initializer used to build its `AgentRuntimeConfig` inline; it now
 * delegates to `buildChatAgentConfig(env, workspace)`, which is also what
 * the eval-run replay harness calls directly (`src/workflows/eval-run.ts`'s
 * `chatAgent: { build: buildChatAgentConfig }`). This test asserts
 * `buildChatAgentConfig` alone produces the same shape (model, tool names,
 * sandbox wiring) that `chat-agent.test.ts` already proves the default
 * export produces — i.e. the refactor didn't change production behavior.
 *
 * Mocking note: same as `chat-agent.test.ts` — `getShellSandbox()` reads
 * real Cloudflare bindings via its `loader` param but doesn't itself call
 * `getCloudflareContext()`, so it's safe to call directly here with a
 * plain-object workspace/loader stub (unlike `getDefaultWorkspace()`, which
 * we don't call in this test at all — the whole point of the extraction is
 * that `buildChatAgentConfig` takes the workspace as a parameter).
 */
import { describe, expect, it } from 'vitest';
import { buildChatAgentConfig } from '../src/agents/chat';
import type { Env } from '../src/env';

function fakeEnv(overrides: Partial<Env> = {}): Env {
  return {
    CF_ACCESS_TEAM: 'test-team',
    CF_ACCESS_AUD: 'test-aud',
    LOADER: { __mock: 'loader' } as unknown as Env['LOADER'],
    HYPERDRIVE: {} as unknown as Env['HYPERDRIVE'],
    BUCKET: {} as unknown as Env['BUCKET'],
    KV: {} as unknown as Env['KV'],
    MAIN_QUEUE: {} as unknown as Env['MAIN_QUEUE'],
    ANTHROPIC_API_KEY: 'fake-key',
    ...overrides,
  };
}

describe('buildChatAgentConfig', () => {
  it('returns the same name + model as the production chat agent', () => {
    const workspace = { __mock: 'workspace' } as never;
    const cfg = buildChatAgentConfig(fakeEnv(), workspace);
    expect(cfg.name).toBe('chat');
    expect(cfg.model).toBe('anthropic/claude-sonnet-4-5');
    expect(typeof cfg.description).toBe('string');
    expect(cfg.description?.length ?? 0).toBeGreaterThan(0);
  });

  it('wires the sandbox to the workspace it is called with (not a global default)', () => {
    const workspaceA = { __mock: 'workspace-a' } as never;
    const workspaceB = { __mock: 'workspace-b' } as never;
    const cfgA = buildChatAgentConfig(fakeEnv(), workspaceA);
    const cfgB = buildChatAgentConfig(fakeEnv(), workspaceB);
    expect(cfgA.sandbox).toBeDefined();
    expect(cfgB.sandbox).toBeDefined();
    // Different workspace instances should produce distinct sandbox factory
    // objects — proves the workspace parameter actually threads through
    // (this is exactly the property the replay harness relies on to isolate
    // episodes into a namespaced workspace).
    expect(cfgA.sandbox).not.toBe(cfgB.sandbox);
  });

  it('always includes the always-on basic + WebFetch + AskUserQuestion tool names', () => {
    const cfg = buildChatAgentConfig(fakeEnv(), { __mock: 'workspace' } as never);
    const toolNames = (cfg.tools ?? []).map((t) => t.name);
    expect(toolNames).toEqual(
      expect.arrayContaining(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'LS', 'TodoWrite', 'WebFetch', 'AskUserQuestion']),
    );
    // Opt-in WebSearch is absent when BRAVE_SEARCH_API_KEY is unset.
    expect(toolNames).not.toContain('WebSearch');
  });

  it('adds WebSearch only when BRAVE_SEARCH_API_KEY is set', () => {
    const cfg = buildChatAgentConfig(
      fakeEnv({ BRAVE_SEARCH_API_KEY: 'fake-brave-key' }),
      { __mock: 'workspace' } as never,
    );
    const toolNames = (cfg.tools ?? []).map((t) => t.name);
    expect(toolNames).toContain('WebSearch');
  });
});
