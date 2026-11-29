import { describe, expect, it } from 'vitest';
import {
  EPISODE_CAP_BYTES,
  FILE_CAP_BYTES,
  episodeInputSchema,
  normalizeEpisodeInput,
  type ChatEpisodeInput,
  type WorkflowEpisodeInput,
} from '../src/episode';

describe('caps', () => {
  it('are the plan-specified constants', () => {
    expect(FILE_CAP_BYTES).toBe(65536);
    expect(EPISODE_CAP_BYTES).toBe(524288);
  });
});

describe('episodeInputSchema — chat', () => {
  const valid: ChatEpisodeInput = {
    kind: 'chat',
    v: 2,
    history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: [{ type: 'text', text: 'hello' }] }],
    trigger: { text: 'what next?' },
    model: 'anthropic/claude-sonnet-4-5',
    workspaceSeed: { files: {}, totalBytes: 0 },
  };

  it('accepts a well-formed chat episode', () => {
    expect(episodeInputSchema.safeParse(valid).success).toBe(true);
  });

  it('accepts opaque/extra fields on history messages (passthrough, no deep provider validation)', () => {
    const withExtras = {
      ...valid,
      history: [
        { role: 'assistant', content: [], api: 'anthropic-messages', usage: { totalTokens: 42 }, weirdField: { nested: true } },
      ],
    };
    expect(episodeInputSchema.safeParse(withExtras).success).toBe(true);
  });

  it('rejects a missing trigger', () => {
    const { trigger: _trigger, ...rest } = valid;
    expect(episodeInputSchema.safeParse(rest).success).toBe(false);
  });

  it('rejects wrong v', () => {
    expect(episodeInputSchema.safeParse({ ...valid, v: 1 }).success).toBe(false);
  });

  it('rejects a workspace seed file with neither text nor base64', () => {
    const bad = { ...valid, workspaceSeed: { files: { '/a.md': {} }, totalBytes: 0 } };
    expect(episodeInputSchema.safeParse(bad).success).toBe(false);
  });

  it('accepts a workspace seed file with text or base64', () => {
    const withText = { ...valid, workspaceSeed: { files: { '/a.md': { text: 'hi' } }, totalBytes: 2 } };
    const withBase64 = { ...valid, workspaceSeed: { files: { '/a.png': { base64: 'AAAA' } }, totalBytes: 4 } };
    expect(episodeInputSchema.safeParse(withText).success).toBe(true);
    expect(episodeInputSchema.safeParse(withBase64).success).toBe(true);
  });

  it('accepts truncated: true', () => {
    expect(episodeInputSchema.safeParse({ ...valid, workspaceSeed: { files: {}, totalBytes: 0, truncated: true } }).success).toBe(
      true,
    );
  });
});

describe('episodeInputSchema — workflow', () => {
  const valid: WorkflowEpisodeInput = {
    kind: 'workflow',
    v: 2,
    workflow: 'periodic-summary',
    payload: { trigger: 'cron', payload: {} },
    workspaceSeed: { files: {}, totalBytes: 0 },
  };

  it('accepts a well-formed workflow episode without model', () => {
    expect(episodeInputSchema.safeParse(valid).success).toBe(true);
  });

  it('accepts an optional model', () => {
    expect(episodeInputSchema.safeParse({ ...valid, model: 'anthropic/claude-sonnet-4-5' }).success).toBe(true);
  });

  it('rejects a missing workflow name', () => {
    const { workflow: _workflow, ...rest } = valid;
    expect(episodeInputSchema.safeParse(rest).success).toBe(false);
  });

  it('accepts arbitrary payload shapes (unknown)', () => {
    expect(episodeInputSchema.safeParse({ ...valid, payload: [1, 2, 3] }).success).toBe(true);
    expect(episodeInputSchema.safeParse({ ...valid, payload: null }).success).toBe(true);
  });
});

describe('episodeInputSchema — discriminates on kind', () => {
  it('rejects an unknown kind', () => {
    expect(episodeInputSchema.safeParse({ kind: 'turn', v: 2 }).success).toBe(false);
  });
});

describe('normalizeEpisodeInput', () => {
  it('passes a valid v2 chat episode through validated (same shape)', () => {
    const v2: ChatEpisodeInput = {
      kind: 'chat',
      v: 2,
      history: [],
      trigger: { text: 'hi' },
      model: 'anthropic/claude-sonnet-4-5',
      workspaceSeed: { files: {}, totalBytes: 0 },
    };
    expect(normalizeEpisodeInput(v2)).toEqual(v2);
  });

  it('passes a valid v2 workflow episode through validated', () => {
    const v2: WorkflowEpisodeInput = {
      kind: 'workflow',
      v: 2,
      workflow: 'periodic-summary',
      payload: {},
      workspaceSeed: { files: {}, totalBytes: 0 },
    };
    expect(normalizeEpisodeInput(v2)).toEqual(v2);
  });

  it('lifts a v1 turn-shape into a v2 chat episode: history is everything but the last message', () => {
    const v1 = {
      systemInstructions: 'you are helpful',
      inputMessages: [
        { role: 'system', content: 'you are helpful' },
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
        { role: 'user', content: 'second question' },
      ],
      model: 'anthropic/claude-sonnet-4-5',
    };
    const lifted = normalizeEpisodeInput(v1) as ChatEpisodeInput;
    expect(lifted.kind).toBe('chat');
    expect(lifted.v).toBe(2);
    expect(lifted.model).toBe('anthropic/claude-sonnet-4-5');
    // The leading role:'system' message is filtered out of history — only
    // user/assistant/toolResult roles are lifted (final-review fix).
    expect(lifted.history).toEqual(v1.inputMessages.slice(1, -1));
    expect(lifted.trigger.text).toBe('second question');
    expect(lifted.workspaceSeed).toEqual({ files: {}, totalBytes: 0 });
  });

  it('lifts the trigger text from an array-content last message', () => {
    const v1 = {
      inputMessages: [
        { role: 'user', content: [{ type: 'text', text: 'part-a' }, { type: 'text', text: 'part-b' }] },
      ],
      model: 'm',
    };
    const lifted = normalizeEpisodeInput(v1) as ChatEpisodeInput;
    expect(lifted.trigger.text).toBe('part-a\npart-b');
    expect(lifted.history).toEqual([]);
  });

  // (f) v1 lift: trigger is the LAST role:'user' message, not necessarily
  // the literal last message in the array.
  it('lifts the trigger from the last USER-role message even when trailing messages follow it', () => {
    const v1 = {
      inputMessages: [
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
        { role: 'user', content: 'the real trigger' },
        { role: 'assistant', content: [{ type: 'text', text: 'trailing assistant echo, not the trigger' }] },
      ],
      model: 'anthropic/claude-sonnet-4-5',
    };
    const lifted = normalizeEpisodeInput(v1) as ChatEpisodeInput;
    expect(lifted.trigger.text).toBe('the real trigger');
    // history is everything BEFORE the last user-role message.
    expect(lifted.history).toEqual(v1.inputMessages.slice(0, 2));
  });

  it('filters non-user/assistant/toolResult roles (e.g. system) out of the lifted history', () => {
    const v1 = {
      inputMessages: [
        { role: 'system', content: 'you are helpful' },
        { role: 'user', content: 'first question' },
        { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
        { role: 'system', content: 'a mid-conversation system reminder' },
        { role: 'toolResult', content: 'tool output' },
        { role: 'user', content: 'second question' },
      ],
      model: 'anthropic/claude-sonnet-4-5',
    };
    const lifted = normalizeEpisodeInput(v1) as ChatEpisodeInput;
    expect(lifted.history).toEqual([
      { role: 'user', content: 'first question' },
      { role: 'assistant', content: [{ type: 'text', text: 'first answer' }] },
      { role: 'toolResult', content: 'tool output' },
    ]);
    expect(lifted.trigger.text).toBe('second question');
  });

  it('throws a clear error when a v1 turn-shape has no role:"user" message at all', () => {
    const v1 = {
      inputMessages: [{ role: 'assistant', content: [{ type: 'text', text: 'no user message here' }] }],
      model: 'anthropic/claude-sonnet-4-5',
    };
    expect(() => normalizeEpisodeInput(v1)).toThrow(/no role:"user"|no user/i);
  });

  it('throws on a shape that is neither v2 nor v1', () => {
    expect(() => normalizeEpisodeInput({ garbage: true })).toThrow(/unrecognized/);
  });

  it('throws when a "kind" field is present but does not validate as v2 (does not fall back to v1)', () => {
    expect(() => normalizeEpisodeInput({ kind: 'chat', v: 2 })).toThrow(/unrecognized/);
  });
});
