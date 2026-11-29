import { describe, expect, it } from 'vitest';
import type { AgentMessage, ChatEpisodeInput } from '@ice-nine/feedback';
import {
  buildSessionData,
  createPreloadedStore,
  prepareChatReplay,
  wrapAgentForReplay,
  usageFromSavedStore,
} from '../src/replay';

describe('buildSessionData', () => {
  it('builds a deterministic id/parentId chain with leafId = last entry', () => {
    const messages: AgentMessage[] = [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: [{ type: 'text', text: 'hi' }] },
      { role: 'user', content: 'bye' },
    ];
    const data = buildSessionData(messages);
    expect(data.version).toBe(4);
    expect(data.entries).toHaveLength(3);
    expect(data.entries.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(data.entries[0]!.parentId).toBeNull();
    expect(data.entries[1]!.parentId).toBe('e1');
    expect(data.entries[2]!.parentId).toBe('e2');
    expect(data.leafId).toBe('e3');
    expect(data.entries.map((e) => (e as { message: AgentMessage }).message)).toEqual(messages);
  });

  it('leafId is null for an empty message list', () => {
    const data = buildSessionData([]);
    expect(data.entries).toHaveLength(0);
    expect(data.leafId).toBeNull();
    expect(data.version).toBe(4);
  });
});

describe('createPreloadedStore', () => {
  it('load() returns a structural clone per call — mutating the loaded copy does not corrupt the seed', async () => {
    const seed = buildSessionData([{ role: 'user', content: 'hi' }]);
    const store = createPreloadedStore(seed);

    const first = await store.load('any-key');
    expect(first).not.toBeNull();
    (first!.entries[0] as { message: AgentMessage }).message = { role: 'user', content: 'MUTATED' };

    const second = await store.load('any-other-key');
    expect((second!.entries[0] as { message: AgentMessage }).message).toEqual({ role: 'user', content: 'hi' });
  });

  it('load() returns data for ANY key', async () => {
    const seed = buildSessionData([{ role: 'user', content: 'hi' }]);
    const store = createPreloadedStore(seed);
    const a = await store.load('key-a');
    const b = await store.load('completely-different-key');
    expect(a).toEqual(b);
  });

  it('load(id) returns the last save(id) when present (mid-loop reload safety)', async () => {
    // Fresh-review finding: always-seed load would drop tool results if
    // Flue reloads session state mid multi-turn tool loop.
    const seed = buildSessionData([{ role: 'user', content: 'hi' }]);
    const store = createPreloadedStore(seed);
    const updated = buildSessionData([{ role: 'user', content: 'updated' }]);
    await store.save('k', updated);
    expect(store.saved.get('k')).toEqual(updated);

    const loaded = await store.load('k');
    expect((loaded!.entries[0] as { message: AgentMessage }).message).toEqual({ role: 'user', content: 'updated' });

    // Unknown keys still fall back to the seed (single harness per item).
    const other = await store.load('other-key');
    expect((other!.entries[0] as { message: AgentMessage }).message).toEqual({ role: 'user', content: 'hi' });
  });

  it('delete() removes the saved entry', async () => {
    const seed = buildSessionData([]);
    const store = createPreloadedStore(seed);
    await store.save('k', seed);
    await store.delete('k');
    expect(store.saved.has('k')).toBe(false);
  });
});

describe('wrapAgentForReplay', () => {
  it('spreads overrides onto the config returned by the wrapped agent, keeping other fields', async () => {
    const fakeAgent = {
      __flueCreatedAgent: true as const,
      async initialize() {
        return {
          name: 'chat',
          model: 'anthropic/claude-sonnet-4-5',
          instructions: 'be nice',
          tools: [{ name: 'original-tool' }] as never,
        };
      },
    };

    const fakeSandbox = { fake: 'sandbox' } as never;
    const fakePersist = { fake: 'persist' } as never;
    const fakeTools = [{ name: 'replay-tool' }] as never;

    const wrapped = wrapAgentForReplay(fakeAgent, { sandbox: fakeSandbox, persist: fakePersist, tools: fakeTools });
    expect(wrapped.__flueCreatedAgent).toBe(true);

    const config = await wrapped.initialize({} as never);
    expect(config.name).toBe('chat');
    expect(config.instructions).toBe('be nice');
    expect(config.sandbox).toBe(fakeSandbox);
    expect(config.persist).toBe(fakePersist);
    expect(config.tools).toBe(fakeTools);
  });

  it('leaves fields untouched when no override is supplied for them', async () => {
    const fakeAgent = {
      __flueCreatedAgent: true as const,
      async initialize() {
        return { name: 'chat', model: 'anthropic/claude-sonnet-4-5' };
      },
    };
    const wrapped = wrapAgentForReplay(fakeAgent, {});
    const config = await wrapped.initialize({} as never);
    expect(config).toEqual({ name: 'chat', model: 'anthropic/claude-sonnet-4-5' });
  });
});

describe('prepareChatReplay', () => {
  it('v2 passthrough: envelope-fidelity AgentMessage history is used directly (no upgrade)', () => {
    const episode: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history: [
        { role: 'user', content: 'earlier question' },
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'earlier answer' }],
          api: 'anthropic-messages',
          provider: 'anthropic',
          model: 'anthropic/claude-sonnet-4-5',
        },
      ],
      trigger: { text: 'the actual ask' },
      model: 'anthropic/claude-sonnet-4-5',
      workspaceSeed: { files: {}, totalBytes: 0 },
    };

    const prepared = prepareChatReplay(episode);
    expect(prepared.triggerText).toBe('the actual ask');
    expect(prepared.model).toBe('anthropic/claude-sonnet-4-5');
  });

  it('resolves a preloaded store whose seed matches the v2 history verbatim', async () => {
    const history: AgentMessage[] = [
      { role: 'user', content: 'earlier question' },
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'earlier answer' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'anthropic/claude-sonnet-4-5',
      },
    ];
    const episode: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history,
      trigger: { text: 'ask' },
      model: 'anthropic/claude-sonnet-4-5',
      workspaceSeed: { files: {}, totalBytes: 0 },
    };
    const prepared = prepareChatReplay(episode);
    const loaded = await prepared.store.load('any');
    expect(loaded!.entries.map((e) => (e as { message: AgentMessage }).message)).toEqual(history);
  });

  it('v1 wire-shape upgrade: fills assistant envelope fields (api/provider/model) from episode.model', async () => {
    // Lifted v1 history (normalizeEpisodeInput) is wire-shape LlmMessage[] —
    // an assistant message with NO api/provider/model fields, and no
    // toolResult-role message anywhere (the structural signal
    // `looksLikeEnvelopeHistory` uses to detect v2 vs v1 shape).
    const episode: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history: [
        { role: 'user', content: 'earlier question' },
        { role: 'assistant', content: [{ type: 'text', text: 'earlier answer' }] },
      ] as unknown as AgentMessage[],
      trigger: { text: 'ask' },
      model: 'anthropic/claude-opus-4',
      workspaceSeed: { files: {}, totalBytes: 0 },
    };

    const prepared = prepareChatReplay(episode);
    const loaded = await prepared.store.load('any');
    const messages = loaded!.entries.map((e) => (e as { message: AgentMessage }).message);
    expect(messages[0]).toEqual({ role: 'user', content: 'earlier question' });
    const assistant = messages[1] as { role: 'assistant'; api?: string; provider?: string; model?: string; content: unknown };
    expect(assistant.api).toBe('anthropic-messages');
    expect(assistant.provider).toBe('anthropic');
    expect(assistant.model).toBe('anthropic/claude-opus-4');
    expect(assistant.content).toEqual([{ type: 'text', text: 'earlier answer' }]);
  });

  it('falls back to a default model when episode.model is empty', () => {
    const episode: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history: [],
      trigger: { text: 'ask' },
      model: '',
      workspaceSeed: { files: {}, totalBytes: 0 },
    };
    const prepared = prepareChatReplay(episode);
    expect(prepared.model).toBe('anthropic/claude-sonnet-4-5');
  });
});

describe('usageFromSavedStore', () => {
  const entry = (role: string, usage?: Record<string, number>) => ({
    type: 'message', id: 'x', message: { role, ...(usage ? { usage } : {}), content: [] },
  });

  it('sums input+cacheRead+cacheWrite as tokensIn and output as tokensOut across calls', () => {
    const saved = new Map([['replay', {
      entries: [
        entry('user'),
        entry('assistant', { input: 10, output: 5, cacheRead: 100, cacheWrite: 20 }),
        entry('toolResult'),
        entry('assistant', { input: 3, output: 7 }),
      ],
    } as never]]);
    const agg = usageFromSavedStore({ saved }, 1);
    expect(agg).toEqual({ tokensIn: 133, tokensOut: 12, total: 145, calls: 2 });
  });

  it('skips preloaded entries so historical usage is not recounted', () => {
    const saved = new Map([['replay', {
      entries: [
        entry('assistant', { input: 999, output: 999 }), // preloaded history
        entry('assistant', { input: 1, output: 2 }),
      ],
    } as never]]);
    expect(usageFromSavedStore({ saved }, 1)).toEqual({ tokensIn: 1, tokensOut: 2, total: 3, calls: 1 });
  });

  it('returns calls: 0 for an empty store (callers fall back to reply usage)', () => {
    expect(usageFromSavedStore({ saved: new Map() }, 0)).toEqual({ tokensIn: 0, tokensOut: 0, total: 0, calls: 0 });
  });

  it('sums across multiple sessions (a workflow initializing several harnesses)', () => {
    const saved = new Map([
      ['a', { entries: [entry('assistant', { input: 1, output: 1 })] } as never],
      ['b', { entries: [entry('assistant', { input: 2, output: 2 })] } as never],
    ]);
    expect(usageFromSavedStore({ saved }, 0).total).toBe(6);
  });
});
