import { describe, expect, it, vi } from 'vitest';
import type { ChatEpisodeInput, WorkflowEpisodeInput } from '@ice-nine/feedback';
import {
  parseBudgetInt,
  planCaseSelection,
  budgetExceeded, runEpisode, scoreCase,
  type EpisodeInit, type RunEpisodeDeps,
} from '../src/eval-run';

const EMPTY_SEED = { files: {}, totalBytes: 0 };

function chatEpisode(overrides: Partial<ChatEpisodeInput> = {}): ChatEpisodeInput {
  return {
    kind: 'chat',
    v: 2,
    history: [],
    trigger: { text: 'hello there' },
    model: 'anthropic/claude-sonnet-4-5',
    workspaceSeed: EMPTY_SEED,
    ...overrides,
  };
}

function workflowEpisode(overrides: Partial<WorkflowEpisodeInput> = {}): WorkflowEpisodeInput {
  return {
    kind: 'workflow',
    v: 2,
    workflow: 'periodic-summary',
    payload: { trigger: 'cron' },
    workspaceSeed: EMPTY_SEED,
    ...overrides,
  };
}

/** A fake `ctx.init` (`FlueContext['init']`) — returns a fake `FlueHarness`
 * whose `session()`/`sessions.delete()` are spies, and captures the config
 * `wrapAgentForReplay` actually produced (by invoking `initialize()` on the
 * wrapped agent it was handed) so tests can assert on overrides. */
function fakeInit(promptImpl?: (text: string, options: unknown) => Promise<unknown>) {
  const sessionsDeleteSpy = vi.fn(async () => {});
  const sessionSpy = vi.fn(async () => ({
    name: 'replay',
    prompt: promptImpl ?? (async () => ({
      text: 'the replayed answer',
      usage: { input: 10, output: 5 },
      model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
    })),
  }));
  const capturedConfigs: unknown[] = [];
  const capturedNames: (string | undefined)[] = [];
  const init: EpisodeInit<unknown> = vi.fn(async (agent, opts) => {
    capturedNames.push(opts?.name);
    const config = await (agent as { initialize: (ctx: unknown) => Promise<unknown> }).initialize({});
    capturedConfigs.push(config);
    return {
      name: opts?.name ?? 'default',
      session: sessionSpy,
      sessions: { get: vi.fn(), create: vi.fn(), delete: sessionsDeleteSpy },
      shell: vi.fn(),
      fs: {} as never,
    };
  }) as unknown as EpisodeInit<unknown>;
  return { init, sessionsDeleteSpy, sessionSpy, capturedConfigs, capturedNames };
}

/** A fake `makeReplayWorkspace` — avoids needing a real `@cloudflare/shell`
 * SQL backend. `teardown` is a spy so tests can assert it always runs. */
function fakeWorkspace() {
  const teardown = vi.fn(async () => {});
  const workspace = { fakeWorkspace: true } as never;
  const createWorkspace = vi.fn(async () => ({ workspace, teardown }));
  return { createWorkspace, teardown, workspace };
}

function baseDeps(overrides: Partial<RunEpisodeDeps<unknown>> = {}): RunEpisodeDeps<unknown> {
  const { init } = fakeInit();
  const { createWorkspace } = fakeWorkspace();
  return {
    env: {},
    init,
    log: { info: vi.fn() },
    evalRunId: 'run-1',
    itemId: 'item-1',
    episodeTimeoutMs: 5_000,
    dbIsolation: { acquire: vi.fn(async () => ({ db: {}, release: vi.fn(async () => {}) })) },
    createWorkspace,
    getSql: () => ({ fake: 'sql' }),
    ...overrides,
  };
}

describe('budgetExceeded', () => {
  it('false while under budget', () => {
    expect(budgetExceeded(100, 1000)).toBe(false);
  });

  it('true once tokensTotal reaches the budget', () => {
    expect(budgetExceeded(1000, 1000)).toBe(true);
  });

  it('true once tokensTotal exceeds the budget (an already-overshot prior episode)', () => {
    // Design rule: "checked *between* episodes; an in-flight episode may
    // overshoot by at most one episode cap" — a prior episode's overshoot
    // is what trips this check for the NEXT one, not mid-episode.
    expect(budgetExceeded(1500, 1000)).toBe(true);
  });
});

describe('parseBudgetInt', () => {
  it('returns the fallback when unset', () => {
    expect(parseBudgetInt(undefined, 50, 'X')).toBe(50);
  });
  it('parses a valid integer string', () => {
    expect(parseBudgetInt('123', 50, 'X')).toBe(123);
  });
  it('falls back (loudly) on NaN instead of disabling the cap', () => {
    const log = { info: vi.fn() };
    expect(parseBudgetInt('not-a-number', 500_000, 'EVAL_TOKEN_BUDGET', log)).toBe(500_000);
    expect(log.info).toHaveBeenCalledWith('eval_run.bad_env_var', expect.objectContaining({ name: 'EVAL_TOKEN_BUDGET' }));
  });
  it('rejects zero/negative values', () => {
    expect(parseBudgetInt('0', 50, 'X')).toBe(50);
    expect(parseBudgetInt('-5', 50, 'X')).toBe(50);
  });
});

describe('scoreCase — workflow judge normalization', () => {
  it('collapses an envelope-array expected to assistant text on the { data } path', async () => {
    // Round-2 live-confirmed defect: an archive-promoted workflow episode's
    // expected is raw envelopes; judging them against the workflow's
    // structured return is score noise (0.32 observed live).
    const expected = [
      { role: 'assistant', content: [{ type: 'text', text: 'the summary says walnut' }] },
    ];
    let captured: { expected?: unknown; actual?: unknown } = {};
    const judge = async (e: unknown, a: unknown) => {
      captured = { expected: e, actual: a };
      return { score: 1, notes: 'ok' };
    };
    await scoreCase(
      { expected, scoringMode: 'llmJudge' },
      { data: { result: 'the summary says walnut', trigger: 'http' } },
      judge,
    );
    expect(captured.expected).toBe('the summary says walnut');
    // normalizeJson returns the canonical (key-sorted) VALUE; buildJudgePrompt
    // stringifies it later.
    expect(captured.actual).toEqual({ result: 'the summary says walnut', trigger: 'http' });
  });

  it('keeps canonical-JSON comparison for hand-authored structured expected', async () => {
    let captured: { expected?: unknown } = {};
    const judge = async (e: unknown) => {
      captured = { expected: e };
      return { score: 1, notes: 'ok' };
    };
    await scoreCase(
      { expected: { result: 'x', trigger: 'http' }, scoringMode: 'llmJudge' },
      { data: { result: 'x', trigger: 'http' } },
      judge,
    );
    expect(captured.expected).toEqual({ result: 'x', trigger: 'http' });
  });
});

describe('planCaseSelection', () => {
  const c = (id: string, tier: 'golden' | 'production', day: number) => ({
    id, tier, createdAt: new Date(2026, 0, day),
  });

  it('selects all golden (oldest-first) then production NEWEST-first', () => {
    const plan = planCaseSelection(
      [c('p-old', 'production', 1), c('g2', 'golden', 5), c('p-new', 'production', 9), c('g1', 'golden', 2)],
      3,
    );
    expect(plan.chosenIds).toEqual(['g1', 'g2', 'p-new']);
    expect(plan.goldenCount).toBe(2);
    expect(plan.productionCount).toBe(1);
    expect(plan.truncated).toBe(1); // p-old dropped — LOUDLY, via the plan
  });

  it('never starves the newest promotion (the round-4 defect)', () => {
    const many = Array.from({ length: 60 }, (_, i) => c(`p${i}`, 'production', i + 1));
    const plan = planCaseSelection(many, 50);
    // newest 50 chosen; the OLDEST are dropped, not the newest
    expect(plan.chosenIds).toContain('p59');
    expect(plan.chosenIds).not.toContain('p0');
    expect(plan.truncated).toBe(10);
  });

  it('caps golden at maxCases and reports zero production slots', () => {
    const many = Array.from({ length: 5 }, (_, i) => c(`g${i}`, 'golden', i + 1));
    const plan = planCaseSelection([...many, c('p1', 'production', 9)], 3);
    expect(plan.goldenCount).toBe(3);
    expect(plan.productionCount).toBe(0);
    expect(plan.truncated).toBe(3);
  });

  it('empty candidates → empty plan', () => {
    expect(planCaseSelection([], 50)).toEqual({ chosenIds: [], goldenCount: 0, productionCount: 0, truncated: 0 });
  });
});

describe('runEpisode — chat dispatch', () => {
  it('preloads the store handed to persist and prompts with trigger text + model + a signal', async () => {
    let capturedPromptArgs: [string, { model?: string; signal?: AbortSignal }] | undefined;
    const { init, capturedConfigs } = fakeInit(async (text, options) => {
      capturedPromptArgs = [text, options as never];
      return {
        text: 'final answer',
        usage: { input: 3, output: 4 },
        model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
      };
    });
    const { createWorkspace } = fakeWorkspace();

    const chatAgent = {
      build: vi.fn((_env: unknown, workspace: unknown) => ({
        name: 'chat',
        model: 'anthropic/claude-sonnet-4-5',
        sandbox: { boundTo: workspace } as never,
      })),
    };

    const episode = chatEpisode({
      history: [{ role: 'user', content: 'earlier message' }] as never,
      trigger: { text: 'what is the plan' },
    });

    const result = await runEpisode(episode, baseDeps({
      init, createWorkspace, chatAgent,
    }));

    expect(chatAgent.build).toHaveBeenCalledTimes(1);
    // wrapAgentForReplay's persist override is the ONLY thing runEpisode
    // changes for chat — the config's `persist` must be a preloaded store.
    const wrappedConfig = capturedConfigs[0] as { persist?: unknown; sandbox?: unknown };
    expect(wrappedConfig.persist).toBeDefined();
    expect(wrappedConfig.sandbox).toBeDefined(); // untouched pass-through from build()

    expect(capturedPromptArgs?.[0]).toBe('what is the plan');
    expect(capturedPromptArgs?.[1].model).toBe('anthropic/claude-sonnet-4-5');
    expect(capturedPromptArgs?.[1].signal).toBeInstanceOf(AbortSignal);

    expect(result.output).toEqual({ text: 'final answer' });
    expect(result.tokensUsed).toBe(7);
    expect(result.tokensIn).toBe(3);
    expect(result.tokensOut).toBe(4);
    expect(result.model).toBe('anthropic/claude-sonnet-4-5');
  });

  it('chat-agent-not-registered when no chatAgent is configured', async () => {
    const episode = chatEpisode();
    await expect(runEpisode(episode, baseDeps({ chatAgent: undefined }))).rejects.toThrow(
      'chat-agent-not-registered',
    );
  });

  it('tears down the harness session and the workspace on success', async () => {
    const { init, sessionsDeleteSpy } = fakeInit();
    const { createWorkspace, teardown } = fakeWorkspace();
    const chatAgent = { build: () => ({ name: 'chat', model: 'x' }) };

    await runEpisode(chatEpisode(), baseDeps({ init, createWorkspace, chatAgent }));

    expect(sessionsDeleteSpy).toHaveBeenCalledWith('replay');
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  it('tears down the harness session and workspace on failure too', async () => {
    const sessionsDeleteSpy = vi.fn(async () => {});
    const failingInit: EpisodeInit<unknown> = vi.fn(async (agent, opts) => {
      await (agent as { initialize: (ctx: unknown) => Promise<unknown> }).initialize({});
      return {
        name: opts?.name ?? 'default',
        session: vi.fn(async () => ({
          name: 'replay',
          prompt: vi.fn(async () => {
            throw new Error('provider exploded');
          }),
        })),
        sessions: { get: vi.fn(), create: vi.fn(), delete: sessionsDeleteSpy },
        shell: vi.fn(),
        fs: {} as never,
      };
    }) as unknown as EpisodeInit<unknown>;
    const { createWorkspace, teardown } = fakeWorkspace();
    const chatAgent = { build: () => ({ name: 'chat', model: 'x' }) };

    await expect(
      runEpisode(chatEpisode(), baseDeps({ init: failingInit, createWorkspace, chatAgent })),
    ).rejects.toThrow('provider exploded');

    expect(sessionsDeleteSpy).toHaveBeenCalledWith('replay');
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  it('acquires and releases DB isolation only when chatAgent.needsDb is true', async () => {
    const { init } = fakeInit();
    const { createWorkspace } = fakeWorkspace();
    const release = vi.fn(async () => {});
    const acquire = vi.fn(async () => ({ db: {}, release }));

    await runEpisode(chatEpisode(), baseDeps({
      init, createWorkspace,
      chatAgent: { build: () => ({ name: 'chat', model: 'x' }), needsDb: true },
      dbIsolation: { acquire },
    }));
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(false);

    acquire.mockClear();
    const { init: init2 } = fakeInit();
    const { createWorkspace: createWorkspace2 } = fakeWorkspace();
    await runEpisode(chatEpisode(), baseDeps({
      init: init2, createWorkspace: createWorkspace2,
      chatAgent: { build: () => ({ name: 'chat', model: 'x' }) },
      dbIsolation: { acquire },
    }));
    expect(acquire).not.toHaveBeenCalled();
  });

  it('separates tokensIn/tokensOut from the reply usage', async () => {
    const { init } = fakeInit(async () => ({
      text: 'reply',
      usage: { input: 100, output: 50 },
      model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
    }));
    const { createWorkspace } = fakeWorkspace();
    const chatAgent = { build: () => ({ name: 'chat', model: 'x' }) };

    const result = await runEpisode(chatEpisode(), baseDeps({
      init, createWorkspace, chatAgent,
    }));

    expect(result.tokensUsed).toBe(150);
    expect(result.tokensIn).toBe(100);
    expect(result.tokensOut).toBe(50);
  });

  it('aggregates usage across ALL persisted LLM calls, not just the final reply', async () => {
    // Simulate a tool-loop episode: by the time prompt() resolves, Flue has
    // persisted a session containing TWO new assistant envelopes (the
    // tool-calling turn and the final answer), each with its own usage.
    // The final reply's usage covers only the last call - the aggregate
    // must win.
    const savedData = {
      version: 4,
      entries: [
        // one preloaded history entry (episode history below has 1)
        { type: 'message', id: 'e1', message: { role: 'user', content: 'earlier message' } },
        { type: 'message', id: 'n1', message: { role: 'assistant', usage: { input: 30, output: 40, cacheRead: 1000, cacheWrite: 200 }, content: [] } },
        { type: 'message', id: 'n2', message: { role: 'toolResult', toolCallId: 't', content: [] } },
        { type: 'message', id: 'n3', message: { role: 'assistant', usage: { input: 20, output: 60 }, content: [] } },
      ],
      leafId: 'n3',
    };
    const captured: unknown[] = [];
    const { init, capturedConfigs } = fakeInit(async () => {
      const config = capturedConfigs[0] as { persist: { save(id: string, d: unknown): Promise<void> } };
      captured.push(config.persist);
      await config.persist.save('replay', savedData as never);
      return {
        text: 'final answer',
        usage: { input: 20, output: 60 },
        model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
      };
    });
    const { createWorkspace } = fakeWorkspace();
    const chatAgent = { build: () => ({ name: 'chat', model: 'x' }) };
    const episode = chatEpisode({ history: [{ role: 'user', content: 'earlier message' }] as never });

    const result = await runEpisode(episode, baseDeps({ init, createWorkspace, chatAgent }));

    // tokensIn = (30+1000+200) + 20; tokensOut = 40 + 60. The preloaded
    // history entry (skipped by preloadedCount) contributes 0.
    expect(result.tokensIn).toBe(1250);
    expect(result.tokensOut).toBe(100);
    expect(result.tokensUsed).toBe(1350);
  });

  it('defaults tokensIn/tokensOut to 0 when reply has no usage', async () => {
    const { init } = fakeInit(async () => ({
      text: 'reply',
      model: { provider: 'anthropic', id: 'claude-sonnet-4-5' },
    }));
    const { createWorkspace } = fakeWorkspace();
    const chatAgent = { build: () => ({ name: 'chat', model: 'x' }) };

    const result = await runEpisode(chatEpisode(), baseDeps({
      init, createWorkspace, chatAgent,
    }));

    expect(result.tokensUsed).toBe(0);
    expect(result.tokensIn).toBe(0);
    expect(result.tokensOut).toBe(0);
  });
});

describe('runEpisode — workflow dispatch', () => {
  it('invokes the registered run() with a wrapped ctx: payload, env.BUCKET stripped, init name-prefixed', async () => {
    let capturedCtx: { payload: unknown; env: Record<string, unknown> } | undefined;
    let capturedInitName: string | undefined;
    const run = vi.fn(async (rawCtx: unknown) => {
      const ctx = rawCtx as { payload: unknown; env: Record<string, unknown>; init: EpisodeInit<unknown> };
      capturedCtx = ctx;
      const harness = await ctx.init(
        { __flueCreatedAgent: true, initialize: async () => ({ name: 'periodic-summary', model: 'x' }) } as never,
        { name: 'default' },
      );
      await harness.session();
      return { result: 'summary text', trigger: 'cron' };
    });

    const { init } = fakeInit();
    const wrappedInit: EpisodeInit<unknown> = vi.fn(async (agent, opts) => {
      capturedInitName = opts?.name;
      return init(agent, opts);
    }) as unknown as EpisodeInit<unknown>;
    const { createWorkspace } = fakeWorkspace();

    const episode = workflowEpisode({ payload: { trigger: 'cron', payload: { foo: 'bar' } } });

    const result = await runEpisode(episode, baseDeps({
      init: wrappedInit,
      createWorkspace,
      env: { BUCKET: 'a-real-bucket', OTHER: 'kept' },
      workflows: { 'periodic-summary': { run } },
    }));

    expect(run).toHaveBeenCalledTimes(1);
    expect(capturedCtx?.payload).toEqual({ trigger: 'cron', payload: { foo: 'bar' } });
    expect(capturedCtx?.env.BUCKET).toBeUndefined();
    expect(capturedCtx?.env.OTHER).toBe('kept');
    expect(capturedInitName).toBe('replay-item-1-default');

    expect(result.output).toEqual({ data: { result: 'summary text', trigger: 'cron' } });
  });

  it('workflow-not-registered when the episode names an unregistered workflow', async () => {
    const episode = workflowEpisode({ workflow: 'nonexistent-workflow' });
    await expect(
      runEpisode(episode, baseDeps({ workflows: { 'periodic-summary': { run: vi.fn() } } })),
    ).rejects.toThrow('workflow-not-registered');
  });

  it('workflow-not-registered when no workflows are configured at all', async () => {
    const episode = workflowEpisode();
    await expect(runEpisode(episode, baseDeps({ workflows: undefined }))).rejects.toThrow(
      'workflow-not-registered',
    );
  });

  it('replay-timeout when run() does not resolve before episodeTimeoutMs, batch-continuable', async () => {
    const run = vi.fn(() => new Promise(() => {})); // never resolves
    const episode = workflowEpisode();

    await expect(
      runEpisode(episode, baseDeps({
        episodeTimeoutMs: 10,
        workflows: { 'periodic-summary': { run } },
      })),
    ).rejects.toThrow('replay-timeout');
  });

  it('tears down every harness created via the wrapped ctx.init, and the workspace, on success', async () => {
    const sessionsDeleteSpy = vi.fn(async () => {});
    const harnesses: unknown[] = [];
    const init: EpisodeInit<unknown> = vi.fn(async (agent, opts) => {
      await (agent as { initialize: (ctx: unknown) => Promise<unknown> }).initialize({});
      const h = {
        name: opts?.name,
        session: vi.fn(async () => ({})),
        sessions: { delete: sessionsDeleteSpy },
        shell: vi.fn(),
        fs: {} as never,
      };
      harnesses.push(h);
      return h;
    }) as unknown as EpisodeInit<unknown>;
    const { createWorkspace, teardown } = fakeWorkspace();

    const run = vi.fn(async (ctx: { init: EpisodeInit<unknown> }) => {
      await ctx.init({ __flueCreatedAgent: true, initialize: async () => ({}) } as never, { name: 'a' });
      await ctx.init({ __flueCreatedAgent: true, initialize: async () => ({}) } as never, { name: 'b' });
      return { ok: true };
    });

    await runEpisode(workflowEpisode(), baseDeps({
      init, createWorkspace, workflows: { 'periodic-summary': { run } },
    }));

    expect(harnesses).toHaveLength(2);
    expect(sessionsDeleteSpy).toHaveBeenCalledTimes(2);
    expect(teardown).toHaveBeenCalledTimes(1);
  });

  it('respects optional buildSandbox + buildTools hooks, overriding both on nested init', async () => {
    // Fresh-review C1: sandbox alone leaves basicTools closed over the
    // default workspace; buildTools must rebind Read/Write/… to the seed.
    const { init, capturedConfigs } = fakeInit();
    const { createWorkspace, workspace } = fakeWorkspace();
    const sandboxFactory = { custom: 'sandbox' };
    const tools = [{ name: 'Read', description: 'seeded' }];
    const buildSandbox = vi.fn(() => sandboxFactory as never);
    const buildTools = vi.fn(() => tools as never);

    const run = vi.fn(async (ctx: { init: EpisodeInit<unknown> }) => {
      await ctx.init(
        {
          __flueCreatedAgent: true,
          initialize: async () => ({
            name: 'x',
            model: 'y',
            sandbox: { stale: true },
            tools: [{ name: 'Read', description: 'live-default' }],
          }),
        } as never,
        {},
      );
      return { ok: true };
    });

    await runEpisode(workflowEpisode(), baseDeps({
      init, createWorkspace,
      workflows: { 'periodic-summary': { run, buildSandbox, buildTools } },
    }));

    expect(buildSandbox).toHaveBeenCalledTimes(1);
    expect(buildSandbox).toHaveBeenCalledWith(workspace, expect.anything());
    expect(buildTools).toHaveBeenCalledTimes(1);
    expect(buildTools).toHaveBeenCalledWith(workspace, expect.anything());
    const wrappedConfig = capturedConfigs[0] as { sandbox?: unknown; tools?: unknown };
    expect(wrappedConfig.sandbox).toBe(sandboxFactory);
    expect(wrappedConfig.tools).toBe(tools);
  });

  it('acquires and releases DB isolation only when the registration declares needsDb', async () => {
    const { init } = fakeInit();
    const { createWorkspace } = fakeWorkspace();
    const release = vi.fn(async () => {});
    const acquire = vi.fn(async () => ({ db: {}, release }));
    const run = vi.fn(async () => ({ ok: true }));

    await runEpisode(workflowEpisode(), baseDeps({
      init, createWorkspace,
      workflows: { 'periodic-summary': { run, needsDb: true } },
      dbIsolation: { acquire },
    }));
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(false);
  });

  it('extracts tokensIn/tokensOut from workflow output when usage is present', async () => {
    const { init } = fakeInit();
    const { createWorkspace } = fakeWorkspace();
    const run = vi.fn(async () => ({
      result: 'workflow complete',
      usage: { input: 200, output: 75 },
    }));

    const result = await runEpisode(workflowEpisode(), baseDeps({
      init, createWorkspace,
      workflows: { 'periodic-summary': { run } },
    }));

    expect(result.tokensUsed).toBe(275);
    expect(result.tokensIn).toBe(200);
    expect(result.tokensOut).toBe(75);
  });

  it('defaults workflow tokensIn/tokensOut to 0/0 when usage is not present', async () => {
    const { init } = fakeInit();
    const { createWorkspace } = fakeWorkspace();
    const run = vi.fn(async () => ({ result: 'workflow complete' }));

    const result = await runEpisode(workflowEpisode(), baseDeps({
      init, createWorkspace,
      workflows: { 'periodic-summary': { run } },
    }));

    expect(result.tokensUsed).toBe(0);
    expect(result.tokensIn).toBe(0);
    expect(result.tokensOut).toBe(0);
  });

  it('clears the workflow timeout timer when run() wins the race', async () => {
    vi.useFakeTimers();
    const { init } = fakeInit();
    const { createWorkspace } = fakeWorkspace();
    let resolveRun: ((value: unknown) => void) | undefined;
    const runPromise = new Promise<unknown>(resolve => { resolveRun = resolve; });
    const run = vi.fn(() => runPromise);

    const episodePromise = runEpisode(workflowEpisode({ workflow: 'periodic-summary' }), baseDeps({
      init, createWorkspace,
      episodeTimeoutMs: 5000,
      workflows: { 'periodic-summary': { run } },
    }));

    // Advance time just a bit, not enough to trigger timeout
    vi.advanceTimersByTime(100);
    resolveRun?.(undefined);

    // Now the promise should resolve without being rejected by timeout
    await expect(episodePromise).resolves.toBeDefined();
    expect(run).toHaveBeenCalledTimes(1);

    vi.useRealTimers();
  });
});

describe('scoreCase', () => {
  it('exactMatch: { text } output scores via exactMatchScore', async () => {
    const result = await scoreCase(
      { expected: 'the answer is yes', scoringMode: 'exactMatch' },
      { text: 'the answer is yes' },
    );
    expect(result).toEqual({ value: 1, notes: '', pass: true });
  });

  it('exactMatch: a non-matching { text } output fails', async () => {
    const result = await scoreCase(
      { expected: 'the answer is yes', scoringMode: 'exactMatch' },
      { text: 'the answer is no' },
    );
    expect(result.value).toBe(0);
    expect(result.pass).toBe(false);
  });

  it('exactMatch: a message-envelope-array expected normalizes to assistant text before comparison', async () => {
    const result = await scoreCase(
      {
        expected: [{ role: 'assistant', content: [{ type: 'text', text: 'the answer is yes' }] }],
        scoringMode: 'exactMatch',
      },
      { text: 'the answer is yes' },
    );
    expect(result).toEqual({ value: 1, notes: '', pass: true });
  });

  it('exactMatch: { data } output compares canonicalized JSON, order-insensitive', async () => {
    const result = await scoreCase(
      { expected: { a: 1, b: 2 }, scoringMode: 'exactMatch' },
      { data: { b: 2, a: 1 } },
    );
    expect(result).toEqual({ value: 1, notes: '', pass: true });
  });

  it('exactMatch: mismatched { data } output fails', async () => {
    const result = await scoreCase(
      { expected: { a: 1 }, scoringMode: 'exactMatch' },
      { data: { a: 2 } },
    );
    expect(result.value).toBe(0);
    expect(result.pass).toBe(false);
  });

  it('llmJudge: uses the judge callback for a { text } output', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 0.9, notes: 'close enough' }));
    const result = await scoreCase(
      { expected: 'the answer', scoringMode: 'llmJudge' },
      { text: 'a very similar answer' },
      judge,
    );
    expect(judge).toHaveBeenCalledWith('the answer', 'a very similar answer');
    expect(result).toEqual({ value: 0.9, notes: 'close enough', pass: true });
  });

  it('llmJudge: uses the judge callback for a { data } output, passing the raw data through', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 0.4, notes: 'partial' }));
    const result = await scoreCase(
      { expected: { result: 'x' }, scoringMode: 'llmJudge' },
      { data: { result: 'y' } },
      judge,
    );
    expect(judge).toHaveBeenCalledWith({ result: 'x' }, { result: 'y' });
    expect(result).toEqual({ value: 0.4, notes: 'partial', pass: false });
  });

  it('llmJudge: a throwing judge callback (e.g. JudgeError) yields value 0 + judge-error comment', async () => {
    const judge = async (_e: unknown, _a: unknown): Promise<{ score: number; notes: string }> => {
      throw new Error('judge-error: provider unavailable');
    };
    const result = await scoreCase(
      { expected: 'the answer', scoringMode: 'llmJudge' },
      { text: 'some output' },
      judge,
    );
    expect(result.value).toBe(0);
    expect(result.pass).toBe(false);
    expect(result.notes).toContain('judge-error:');
    expect(result.notes).toContain('provider unavailable');
  });

  it('llmJudge: no judge callback supplied yields value 0 + judge-error comment', async () => {
    const result = await scoreCase(
      { expected: 'the answer', scoringMode: 'llmJudge' },
      { text: 'some output' },
    );
    expect(result.value).toBe(0);
    expect(result.pass).toBe(false);
    expect(result.notes).toBe('judge-error: no judge callback supplied');
  });

  it('llmJudge: { text } output + message-envelope-array expected reaches the judge as extracted plain text, not raw envelope JSON (live-caught defect)', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 1, notes: 'match' }));
    const expected = [{ role: 'assistant', content: [{ type: 'text', text: 'pineapple' }] }];
    await scoreCase(
      { expected, scoringMode: 'llmJudge' },
      { text: 'pineapple' },
      judge,
    );
    // Both sides must be like-for-like plain text — no structural envelope
    // noise for the judge to penalize.
    expect(judge).toHaveBeenCalledWith('pineapple', 'pineapple');
  });

  it('llmJudge: { text } output + plain-string expected passes through unchanged', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 1, notes: '' }));
    await scoreCase(
      { expected: 'the answer', scoringMode: 'llmJudge' },
      { text: 'the answer' },
      judge,
    );
    expect(judge).toHaveBeenCalledWith('the answer', 'the answer');
  });

  it('llmJudge: { text } output + a human-correction {text} object extracts its text', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 1, notes: '' }));
    await scoreCase(
      { expected: { text: 'corrected answer' }, scoringMode: 'llmJudge' },
      { text: 'corrected answer' },
      judge,
    );
    expect(judge).toHaveBeenCalledWith('corrected answer', 'corrected answer');
  });

  it('llmJudge: { data } output (workflow structured output) sends canonical JSON on both sides regardless of key order', async () => {
    const judge = vi.fn(async (_expected: unknown, _actual: unknown) => ({ score: 1, notes: '' }));
    await scoreCase(
      { expected: { b: 2, a: 1 }, scoringMode: 'llmJudge' },
      { data: { a: 1, b: 2 } },
      judge,
    );
    expect(judge).toHaveBeenCalledWith({ a: 1, b: 2 }, { a: 1, b: 2 });
  });
});
