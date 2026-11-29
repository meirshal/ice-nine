import { describe, expect, it } from 'vitest';
import type { AgentMessage, AssistantMessage, LlmMessage, ToolResultMessage } from '../src/episode';
import { extractTrailingUserText, reassembleEpisodeHistory, type ArchivedTurn } from '../src/reassemble';

/** Fixtures modeled on the real archive shape verified in the T0 spike
 * (`git show 81479fc:apps/agent-1/tests/replay-spike.test.ts`) — full
 * assistant envelopes (api/provider/model/usage/stopReason/timestamp). */
function assistantEnvelope(content: AssistantMessage['content'], createdAt: Date): AssistantMessage {
  return {
    role: 'assistant',
    content,
    api: 'anthropic-messages',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    usage: {
      input: 1,
      output: 1,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 2,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: 'stop',
    timestamp: createdAt.getTime(),
  };
}

function toolResultEnvelope(toolCallId: string, text: string, createdAt: Date): ToolResultMessage {
  return {
    role: 'toolResult',
    toolCallId,
    toolName: 'Read',
    content: [{ type: 'text', text }],
    isError: false,
    timestamp: createdAt.getTime(),
  };
}

/** A single-LLM-call turn: one new user message in, one assistant reply out
 * (no tool loop). Mirrors the OLD (pre-fix) single-row-per-turn shape,
 * still valid as long as each row's `inputMessages` legitimately includes
 * everything before it (so the delta-based grouping sees the new user
 * message as a fresh delta). */
function simpleTurn(
  priorContext: LlmMessage[],
  userText: string,
  assistantContent: AssistantMessage['content'],
  createdAt: Date,
): { row: ArchivedTurn; context: LlmMessage[] } {
  const inputMessages: LlmMessage[] = [...priorContext, { role: 'user', content: userText }];
  const assistant = assistantEnvelope(assistantContent, createdAt);
  const row: ArchivedTurn = { inputMessages, outputMessages: [assistant], createdAt };
  return { row, context: [...inputMessages, assistant as unknown as LlmMessage] };
}

/**
 * Builds a realistic tool-loop prompt group: ONE new user message
 * (`userText`), followed by `steps` archive rows where each row's
 * `inputMessages` is the full growing wire context (mirroring the real
 * archived session: input_msgs growing 1,3,5,7,9,11 for a 6-row loop) and
 * every row but the last emits `[assistant(toolCall), toolResult]`; the
 * last row emits a final `assistant(text)` reply.
 */
function buildToolLoopGroup(
  priorContext: LlmMessage[],
  userText: string,
  steps: number,
  startTime: Date,
): { rows: ArchivedTurn[]; context: LlmMessage[] } {
  let context: LlmMessage[] = [...priorContext, { role: 'user', content: userText }];
  const rows: ArchivedTurn[] = [];

  for (let i = 0; i < steps; i++) {
    const createdAt = new Date(startTime.getTime() + i * 1000);
    const isLast = i === steps - 1;
    const outputMessages: AgentMessage[] = isLast
      ? [assistantEnvelope([{ type: 'text', text: `final answer ${i}` }], createdAt)]
      : [
          assistantEnvelope([{ type: 'toolCall', id: `call-${i}`, name: 'Read', arguments: { path: `/f${i}.md` } }], createdAt),
          toolResultEnvelope(`call-${i}`, `result-${i}`, createdAt),
        ];

    rows.push({ id: `row-${i}`, inputMessages: [...context], outputMessages, createdAt });
    for (const m of outputMessages) {
      context = [...context, m as unknown as LlmMessage];
    }
  }

  return { rows, context };
}

describe('extractTrailingUserText', () => {
  it('reads a string-content user message', () => {
    expect(extractTrailingUserText([{ role: 'user', content: 'hello' }])).toBe('hello');
  });

  it('reads the LAST user message when multiple are present', () => {
    expect(
      extractTrailingUserText([
        { role: 'user', content: 'first' },
        { role: 'assistant', content: [] },
        { role: 'user', content: 'second' },
      ]),
    ).toBe('second');
  });

  it('joins array-content text parts', () => {
    expect(
      extractTrailingUserText([
        { role: 'user', content: [{ type: 'text', text: 'part-a' }, { type: 'text', text: 'part-b' }] },
      ]),
    ).toBe('part-a\npart-b');
  });

  it('returns null when there is no user message', () => {
    expect(extractTrailingUserText([{ role: 'assistant', content: [] }])).toBeNull();
  });
});

describe('reassembleEpisodeHistory', () => {
  it('interleaves user + assistant messages per (single-row) turn, in order', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const t1 = new Date('2026-07-01T00:05:00.000Z');
    const first = simpleTurn([], 'what layers does the stack have?', [{ type: 'text', text: 'three layers...' }], t0);
    const second = simpleTurn(first.context, 'tell me more about layer two', [{ type: 'text', text: 'layer two is...' }], t1);

    const { messages, strippedThinkingCount, prunedToolCallCount } = reassembleEpisodeHistory([first.row, second.row]);

    expect(messages).toHaveLength(4);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(strippedThinkingCount).toBe(0);
    expect(prunedToolCallCount).toBe(0);
  });

  it('sorts turns by createdAt regardless of input order', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const t1 = new Date('2026-07-01T00:05:00.000Z');
    const early = simpleTurn([], 'first', [{ type: 'text', text: 'a1' }], t0);
    const late = simpleTurn(early.context, 'second', [{ type: 'text', text: 'a2' }], t1);
    const { messages } = reassembleEpisodeHistory([late.row, early.row]);
    expect(messages[0]).toMatchObject({ role: 'user', content: 'first' });
    expect(messages[2]).toMatchObject({ role: 'user', content: 'second' });
  });

  // (a) the 2-row tool-loop scenario from the review: row1 in:[user]
  // out:[assistant(toolCall),toolResult]; row2 in:[user,assistant,toolResult]
  // out:[assistant(text)] -> history must be user, assistant(toolCall),
  // toolResult, assistant(text) with NO duplicate user message.
  it('a 2-row tool loop for ONE user prompt emits exactly one user message', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const { rows } = buildToolLoopGroup([], 'read the readme and summarize it', 2, t0);

    const { messages, prunedToolCallCount } = reassembleEpisodeHistory(rows);

    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'toolResult', 'assistant']);
    expect(messages.filter((m) => m.role === 'user')).toHaveLength(1);
    expect(prunedToolCallCount).toBe(0);

    const firstAssistant = messages[1];
    if (firstAssistant?.role === 'assistant') {
      expect(firstAssistant.content.some((c) => c.type === 'toolCall')).toBe(true);
    }
    const lastAssistant = messages[3];
    if (lastAssistant?.role === 'assistant') {
      expect(lastAssistant.content).toEqual([{ type: 'text', text: 'final answer 1' }]);
    }
  });

  // (b) 6-row single-group fixture mirroring the real session growth
  // (input_msgs 1,3,5,7,9,11) -> exactly ONE user message emitted.
  it('a 6-row single prompt group (real session growth 1,3,5,7,9,11) emits exactly one user message', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const { rows } = buildToolLoopGroup([], 'do a multi-step task', 6, t0);

    expect(rows.map((r) => r.inputMessages.length)).toEqual([1, 3, 5, 7, 9, 11]);

    const { messages } = reassembleEpisodeHistory(rows);
    const userMessages = messages.filter((m) => m.role === 'user');
    expect(userMessages).toHaveLength(1);
    expect(userMessages[0]).toMatchObject({ content: 'do a multi-step task' });
    // 5 toolCall/toolResult pairs + 1 final text reply = 5*2 + 1 = 11 output
    // envelopes, plus the single leading user message.
    expect(messages).toHaveLength(12);
  });

  // (c) two-group fixture (a real second user turn) -> two user messages at
  // the right positions, each group's outputs concatenated in between.
  it('two prompt groups (a genuine second user turn) emit two user messages at the right positions', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const t1 = new Date('2026-07-01T00:10:00.000Z');
    const group1 = buildToolLoopGroup([], 'first question needing tools', 3, t0);
    const group2 = buildToolLoopGroup(group1.context, 'second question, no tools needed', 1, t1);

    const { messages } = reassembleEpisodeHistory([...group1.rows, ...group2.rows]);

    const userIndices = messages.reduce<number[]>((acc, m, i) => (m.role === 'user' ? [...acc, i] : acc), []);
    expect(userIndices).toHaveLength(2);
    expect(messages[userIndices[0]!]).toMatchObject({ content: 'first question needing tools' });
    expect(messages[userIndices[1]!]).toMatchObject({ content: 'second question, no tools needed' });

    // group1: 1 user + (2 toolCall/toolResult pairs + 1 final text) = 1 + 5 = 6
    // group2: 1 user + 1 final text = 2
    expect(messages).toHaveLength(8);
    expect(userIndices[0]).toBe(0);
    expect(userIndices[1]).toBe(6);
  });

  it('preserves toolCall/toolResult pairing verbatim when a matching result exists', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const row: ArchivedTurn = {
      inputMessages: [{ role: 'user', content: 'read the readme' }],
      outputMessages: [
        assistantEnvelope([{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: { path: '/README.md' } }], t0),
        toolResultEnvelope('call-1', 'readme contents', t0),
      ],
      createdAt: t0,
    };

    const { messages, prunedToolCallCount } = reassembleEpisodeHistory([row]);
    expect(messages.map((m) => m.role)).toEqual(['user', 'assistant', 'toolResult']);
    expect(prunedToolCallCount).toBe(0);

    const assistant = messages[1];
    if (assistant?.role === 'assistant') {
      const call = assistant.content[0];
      expect(call?.type).toBe('toolCall');
      if (call?.type === 'toolCall') {
        const toolResult = messages[2];
        expect(toolResult?.role).toBe('toolResult');
        if (toolResult?.role === 'toolResult') {
          expect(toolResult.toolCallId).toBe(call.id);
        }
      }
    }
  });

  it('prunes a dangling toolCall (no matching toolResult anywhere in the group) from the assistant message', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const row: ArchivedTurn = {
      inputMessages: [{ role: 'user', content: 'read the readme' }],
      outputMessages: [
        assistantEnvelope(
          [
            { type: 'text', text: 'let me check' },
            { type: 'toolCall', id: 'call-orphan', name: 'Read', arguments: { path: '/README.md' } },
          ],
          t0,
        ),
        // no toolResult — the call never got answered in the archive.
      ],
      createdAt: t0,
    };

    const { messages, prunedToolCallCount } = reassembleEpisodeHistory([row]);
    expect(prunedToolCallCount).toBe(1);
    const assistant = messages[1];
    if (assistant?.role === 'assistant') {
      expect(assistant.content.some((c) => c.type === 'toolCall')).toBe(false);
      expect(assistant.content.some((c) => c.type === 'text')).toBe(true);
    }
  });

  it('keeps a toolCall answered within its own group, prunes only truly dangling ones across groups', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const t1 = new Date('2026-07-01T00:05:00.000Z');
    const answered = simpleTurn([], 'read a', [{ type: 'toolCall', id: 'call-a', name: 'Read', arguments: {} }], t0);
    // Give the "answered" group its toolResult as a second row in the same
    // group so it's a genuine tool-loop continuation (no new user message).
    const answeredResultRow: ArchivedTurn = {
      inputMessages: answered.context,
      outputMessages: [toolResultEnvelope('call-a', 'ok', t0)],
      createdAt: new Date(t0.getTime() + 500),
    };
    const dangling = simpleTurn(
      [...answered.context, { role: 'toolResult', toolCallId: 'call-a', content: 'ok' } as LlmMessage],
      'read b',
      [
        { type: 'text', text: 'let me check b' },
        { type: 'toolCall', id: 'call-b', name: 'Read', arguments: {} },
      ],
      t1,
    );

    const { messages, prunedToolCallCount } = reassembleEpisodeHistory([answered.row, answeredResultRow, dangling.row]);
    expect(prunedToolCallCount).toBe(1);

    const answeredAssistant = messages[1];
    if (answeredAssistant?.role === 'assistant') {
      expect(answeredAssistant.content.some((c) => c.type === 'toolCall')).toBe(true);
    }
    const danglingAssistant = messages[messages.length - 1];
    if (danglingAssistant?.role === 'assistant') {
      expect(danglingAssistant.content.some((c) => c.type === 'toolCall')).toBe(false);
    }
  });

  it('strips thinking content items by default, keeps everything else', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const row: ArchivedTurn = {
      inputMessages: [{ role: 'user', content: 'why?' }],
      outputMessages: [
        assistantEnvelope(
          [
            { type: 'thinking', thinking: 'internal reasoning', thinkingSignature: 'sig-abc' },
            { type: 'text', text: 'because reasons' },
          ],
          t0,
        ),
      ],
      createdAt: t0,
    };

    const { messages, strippedThinkingCount } = reassembleEpisodeHistory([row]);
    expect(strippedThinkingCount).toBe(1);
    const assistant = messages[1];
    if (assistant?.role === 'assistant') {
      expect(assistant.content.some((c) => c.type === 'thinking')).toBe(false);
      expect(assistant.content.some((c) => c.type === 'text')).toBe(true);
    }
  });

  it('keeps thinking content items (and signatures) when stripThinking: false', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const row: ArchivedTurn = {
      inputMessages: [{ role: 'user', content: 'why?' }],
      outputMessages: [
        assistantEnvelope(
          [{ type: 'thinking', thinking: 'internal reasoning', thinkingSignature: 'sig-abc' }, { type: 'text', text: 'because' }],
          t0,
        ),
      ],
      createdAt: t0,
    };

    const { messages, strippedThinkingCount } = reassembleEpisodeHistory([row], { stripThinking: false });
    expect(strippedThinkingCount).toBe(0);
    const assistant = messages[1];
    if (assistant?.role === 'assistant') {
      const thinking = assistant.content.find((c) => c.type === 'thinking');
      expect(thinking).toBeDefined();
      if (thinking?.type === 'thinking') {
        expect(thinking.thinkingSignature).toBe('sig-abc');
      }
    }
  });

  // (e) an assistant envelope whose content becomes empty after
  // thinking-strip is dropped entirely rather than emitted as an empty
  // envelope.
  it('drops an assistant envelope that becomes empty after thinking-strip', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const row: ArchivedTurn = {
      inputMessages: [{ role: 'user', content: 'think quietly' }],
      outputMessages: [
        assistantEnvelope([{ type: 'thinking', thinking: 'just reasoning, no visible reply', thinkingSignature: 'sig-x' }], t0),
      ],
      createdAt: t0,
    };

    const { messages, strippedThinkingCount } = reassembleEpisodeHistory([row]);
    expect(strippedThinkingCount).toBe(1);
    expect(messages.map((m) => m.role)).toEqual(['user']);
  });

  it('handles a turn with no discernible user message by only emitting output messages', () => {
    const turns: ArchivedTurn[] = [
      {
        inputMessages: [{ role: 'assistant', content: [] }],
        outputMessages: [
          {
            role: 'assistant',
            content: [{ type: 'text', text: 'orphaned reply' }],
            api: 'anthropic-messages',
            provider: 'anthropic',
            model: 'claude-sonnet-4-5',
            usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
            stopReason: 'stop',
            timestamp: Date.now(),
          },
        ],
        createdAt: new Date(),
      },
    ];
    const { messages } = reassembleEpisodeHistory(turns);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.role).toBe('assistant');
  });

  it('returns an empty message list for an empty turn list', () => {
    expect(reassembleEpisodeHistory([]).messages).toEqual([]);
  });

  it('warns (and defensively starts a new group) when inputMessages shrinks unexpectedly', () => {
    const t0 = new Date('2026-07-01T00:00:00.000Z');
    const t1 = new Date('2026-07-01T00:05:00.000Z');
    const row1: ArchivedTurn = {
      id: 'row-1',
      // Only ONE role:'user' entry (padded with non-user entries so this
      // row's inputMessages.length is 3, letting row2 below "shrink").
      inputMessages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'a' },
        { role: 'assistant', content: [{ type: 'text', text: 'inline' }] },
      ],
      outputMessages: [assistantEnvelope([{ type: 'text', text: 'a-reply' }], t0)],
      createdAt: t0,
    };
    const row2: ArchivedTurn = {
      id: 'row-2',
      // shrunk vs. row1 — shouldn't happen in a real archive.
      inputMessages: [{ role: 'user', content: 'c' }],
      outputMessages: [assistantEnvelope([{ type: 'text', text: 'c-reply' }], t1)],
      createdAt: t1,
    };

    const { messages, warnings } = reassembleEpisodeHistory([row1, row2]);
    expect(warnings.length).toBeGreaterThan(0);
    expect(warnings[0]).toMatch(/row-2|shorter/i);
    // still produces a sensible result: row2 treated as its own new group.
    expect(messages.filter((m) => m.role === 'user')).toHaveLength(2);
  });
});
