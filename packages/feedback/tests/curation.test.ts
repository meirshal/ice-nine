import { describe, expect, it, vi } from 'vitest';
import { buildAnnotation, freezeEpisode, seedGoldenFixtures, type FreezeEpisodeTrace, type GoldenFixtureFile } from '../src/curation';
import type { ChatEpisodeInput, WorkflowEpisodeInput } from '../src/episode';

describe('buildAnnotation', () => {
  it('maps approved to value 1 with no correction', () => {
    const s = buildAnnotation({ traceId: 'x', action: 'approved', decidedBy: 'reviewer@example.com' });
    expect(s).toMatchObject({ targetType: 'trace', targetId: 'x', source: 'human', name: 'approval', value: 1 });
  });
  it('maps edited to 0.5 and carries the correction', () => {
    const s = buildAnnotation({ traceId: 'x', action: 'edited', correction: { text: 'fixed' }, decidedBy: 'm' });
    expect(s.value).toBe(0.5);
    expect(s.correction).toEqual({ text: 'fixed' });
  });
  it('rejects edited without correction', () => {
    expect(() => buildAnnotation({ traceId: 'x', action: 'edited', decidedBy: 'm' })).toThrow(/correction/);
  });
});


describe('freezeEpisode', () => {
  const t0 = new Date('2026-07-01T00:00:00.000Z');
  const t1 = new Date('2026-07-01T00:05:00.000Z');

  const priorTrace: FreezeEpisodeTrace = {
    id: 'trace-0',
    inputMessages: [{ role: 'user', content: 'what layers does the stack have?' }],
    outputMessages: [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'three layers...' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        stopReason: 'stop',
        timestamp: t0.getTime(),
      },
    ],
    createdAt: t0,
    model: 'anthropic/claude-sonnet-4-5',
  };

  const triggerTrace: FreezeEpisodeTrace = {
    id: 'trace-1',
    inputMessages: [
      { role: 'user', content: 'what layers does the stack have?' },
      { role: 'assistant', content: [{ type: 'text', text: 'three layers...' }] },
      { role: 'user', content: 'tell me more about layer two' },
    ],
    outputMessages: [
      {
        role: 'assistant',
        content: [{ type: 'text', text: 'layer two is the platform layer.' }],
        api: 'anthropic-messages',
        provider: 'anthropic',
        model: 'claude-sonnet-4-5',
        stopReason: 'stop',
        timestamp: t1.getTime(),
      },
    ],
    createdAt: t1,
    model: 'anthropic/claude-sonnet-4-5',
  };

  it('chat: reassembles history from traces before the trigger and extracts trigger.text', () => {
    const frozen = freezeEpisode({
      kind: 'chat',
      traces: [priorTrace, triggerTrace],
      triggerTraceId: 'trace-1',
      correction: null,
      workspaceSeed: { files: {}, totalBytes: 0 },
    });

    const input = frozen.input as ChatEpisodeInput;
    expect(input.kind).toBe('chat');
    expect(input.v).toBe(2);
    expect(input.model).toBe('anthropic/claude-sonnet-4-5');
    expect(input.trigger.text).toBe('tell me more about layer two');
    // history = reassembled from priorTrace only (1 user + 1 assistant)
    expect(input.history).toHaveLength(2);
    expect(input.history.map((m) => m.role)).toEqual(['user', 'assistant']);
    // no correction -> expected falls back to the trigger trace's own output
    expect(frozen.expected).toEqual(triggerTrace.outputMessages);
    expect(frozen.scoringMode).toBe('llmJudge');
  });

  it('chat: a human correction wins over the trigger trace output', () => {
    const correction = { text: 'the corrected final answer' };
    const frozen = freezeEpisode({
      kind: 'chat',
      traces: [priorTrace, triggerTrace],
      triggerTraceId: 'trace-1',
      correction,
      workspaceSeed: { files: {}, totalBytes: 0 },
    });
    expect(frozen.expected).toEqual(correction);
  });

  it('chat: throws when triggerTraceId is not among traces', () => {
    expect(() =>
      freezeEpisode({
        kind: 'chat',
        traces: [priorTrace],
        triggerTraceId: 'does-not-exist',
        correction: null,
        workspaceSeed: { files: {}, totalBytes: 0 },
      }),
    ).toThrow(/not found/);
  });

  it('workflow: uses workflowMeta directly, no history reassembly', () => {
    const frozen = freezeEpisode({
      kind: 'workflow',
      traces: [triggerTrace],
      triggerTraceId: 'trace-1',
      correction: null,
      workspaceSeed: { files: { '/notes/a.md': { text: 'seed' } }, totalBytes: 4 },
      workflowMeta: { workflow: 'periodic-summary', payload: { trigger: 'cron', payload: {} } },
    });

    const input = frozen.input as WorkflowEpisodeInput;
    expect(input.kind).toBe('workflow');
    expect(input.workflow).toBe('periodic-summary');
    expect(input.payload).toEqual({ trigger: 'cron', payload: {} });
    expect(input.workspaceSeed.files['/notes/a.md']).toEqual({ text: 'seed' });
    expect(frozen.expected).toEqual(triggerTrace.outputMessages);
  });

  it('workflow: a human correction wins over the trigger trace output', () => {
    const correction = { result: 'corrected summary' };
    const frozen = freezeEpisode({
      kind: 'workflow',
      traces: [triggerTrace],
      triggerTraceId: 'trace-1',
      correction,
      workspaceSeed: { files: {}, totalBytes: 0 },
      workflowMeta: { workflow: 'periodic-summary', payload: {} },
    });
    expect(frozen.expected).toEqual(correction);
  });

  it('workflow: throws without workflowMeta', () => {
    expect(() =>
      freezeEpisode({
        kind: 'workflow',
        traces: [triggerTrace],
        triggerTraceId: 'trace-1',
        correction: null,
        workspaceSeed: { files: {}, totalBytes: 0 },
      }),
    ).toThrow(/workflowMeta/);
  });

  // (d) freezeEpisode with a trigger mid-loop: triggerTraceId names a
  // CONTINUATION row (not the group's last row). expected must still be
  // the trigger GROUP's last row's outputMessages (the final answer of
  // that tool loop), and history must exclude the WHOLE trigger group, not
  // just the rows up to triggerTraceId.
  it('chat: trigger mid-loop resolves at prompt-group granularity', () => {
    const loopUser: FreezeEpisodeTrace = {
      id: 'loop-user-row',
      // Cumulative wire context: the whole session so far (priorTrace's
      // exchange) PLUS this row's own new user message.
      inputMessages: [
        { role: 'user', content: 'what layers does the stack have?' },
        { role: 'assistant', content: [{ type: 'text', text: 'three layers...' }] },
        { role: 'user', content: 'read the readme and summarize it' },
      ],
      outputMessages: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: { path: '/README.md' } }],
          api: 'anthropic-messages',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          stopReason: 'stop',
          timestamp: t0.getTime(),
        },
      ],
      createdAt: t0,
      model: 'anthropic/claude-sonnet-4-5',
    };
    const loopToolResultRow: FreezeEpisodeTrace = {
      id: 'loop-tool-result-row',
      inputMessages: [
        ...loopUser.inputMessages,
        { role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: { path: '/README.md' } }] },
        { role: 'toolResult', toolCallId: 'call-1', content: 'readme contents' },
      ],
      outputMessages: [
        {
          role: 'assistant',
          content: [{ type: 'text', text: 'the readme says: ...' }],
          api: 'anthropic-messages',
          provider: 'anthropic',
          model: 'claude-sonnet-4-5',
          stopReason: 'stop',
          timestamp: new Date(t0.getTime() + 1000).getTime(),
        },
      ],
      createdAt: new Date(t0.getTime() + 1000),
      model: 'anthropic/claude-sonnet-4-5',
    };

    const frozen = freezeEpisode({
      kind: 'chat',
      traces: [priorTrace, loopUser, loopToolResultRow],
      // names the CONTINUATION row, not the loop's final row.
      triggerTraceId: 'loop-user-row',
      correction: null,
      workspaceSeed: { files: {}, totalBytes: 0 },
    });

    const input = frozen.input as ChatEpisodeInput;
    // history = only the complete group BEFORE the trigger group (priorTrace).
    expect(input.history).toHaveLength(2);
    expect(input.history.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(input.trigger.text).toBe('read the readme and summarize it');
    // expected = the trigger GROUP's LAST row's outputMessages — the final
    // answer of the loop, not loopUser's own (mid-loop) toolCall output.
    expect(frozen.expected).toEqual(loopToolResultRow.outputMessages);
  });
});

describe('seedGoldenFixtures', () => {
  function fakePrisma(datasetId = 'ds-1') {
    return {
      dataset: {
        upsert: vi.fn(async () => ({ id: datasetId })),
      },
      datasetItem: {
        deleteMany: vi.fn(async () => ({ count: 0 })),
        updateMany: vi.fn(async () => ({ count: 0 })),
        createMany: vi.fn(async () => ({ count: 1 })),
      },
    };
  }

  const fixture: GoldenFixtureFile = {
    agentName: 'chat',
    name: 'golden',
    items: [
      { input: { kind: 'chat' }, expected: 'ok', scoringMode: 'exactMatch' },
    ],
  };

  it('retires existing active items instead of deleting them (preserves eval history / avoids FK violation)', async () => {
    const prisma = fakePrisma('ds-1');
    await seedGoldenFixtures(prisma as never, fixture);

    expect(prisma.datasetItem.updateMany).toHaveBeenCalledWith({
      where: { datasetId: 'ds-1', status: 'active' },
      data: { status: 'retired' },
    });
    expect(prisma.datasetItem.deleteMany).not.toHaveBeenCalled();
  });

  it('creates the new items after retiring the old ones', async () => {
    const prisma = fakePrisma('ds-1');
    const n = await seedGoldenFixtures(prisma as never, fixture);

    expect(prisma.datasetItem.createMany).toHaveBeenCalledWith({
      data: [{ datasetId: 'ds-1', input: { kind: 'chat' }, expected: 'ok', scoringMode: 'exactMatch' }],
    });
    expect(n).toBe(1);
  });

  it('retires before creating (ordering matters — new items must stay active)', async () => {
    const prisma = fakePrisma('ds-1');
    const calls: string[] = [];
    prisma.datasetItem.updateMany.mockImplementation(async () => {
      calls.push('updateMany');
      return { count: 0 };
    });
    prisma.datasetItem.createMany.mockImplementation(async () => {
      calls.push('createMany');
      return { count: 1 };
    });

    await seedGoldenFixtures(prisma as never, fixture);

    expect(calls).toEqual(['updateMany', 'createMany']);
  });

  it('wraps retire+create in $transaction when the client provides it', async () => {
    const prisma = fakePrisma('ds-1');
    const txClient = fakePrisma('ds-1');
    const $transaction = vi.fn(async (fn: (tx: typeof txClient) => Promise<number>) => fn(txClient));
    const n = await seedGoldenFixtures({ ...prisma, $transaction } as never, fixture);
    expect($transaction).toHaveBeenCalledTimes(1);
    expect(txClient.datasetItem.updateMany).toHaveBeenCalled();
    expect(txClient.datasetItem.createMany).toHaveBeenCalled();
    // Outer client must not have been used for item ops (all went through tx).
    expect(prisma.datasetItem.updateMany).not.toHaveBeenCalled();
    expect(n).toBe(1);
  });
});
