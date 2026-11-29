import { describe, expect, it } from 'vitest';
import { buildPromoteResponse, findTriggerPromptGroup, PromoteError, type PromoteContext } from '../src/server/promote';
import type { ChatEpisodeInput, FreezeEpisodeTrace, WorkflowEpisodeInput } from '@ice-nine/feedback';

const t0 = new Date('2026-07-01T00:00:00.000Z');
const t1 = new Date('2026-07-01T00:05:00.000Z');

const priorTrace: FreezeEpisodeTrace = {
  id: 'trace-0',
  inputMessages: [{ role: 'user', content: 'what layers does the stack have?' }],
  outputMessages: [
    {
      role: 'assistant',
      content: [{ type: 'text', text: 'three layers...' }],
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
      stopReason: 'stop',
      timestamp: t1.getTime(),
    },
  ],
  createdAt: t1,
  model: 'anthropic/claude-sonnet-4-5',
};

const baseChatCtx: PromoteContext = {
  triggerTraceId: 'trace-1',
  session: { agentName: 'chat', kind: 'chat', payload: null },
  traces: [priorTrace, triggerTrace],
  correction: null,
  snapshot: null,
};

describe('buildPromoteResponse — chat', () => {
  it('happy path with a T-1 snapshot: seeds the workspace and produces no warnings', () => {
    const result = buildPromoteResponse({
      ...baseChatCtx,
      snapshot: { files: { '/notes/a.md': { text: 'seed' } }, totalBytes: 4, truncated: false },
    });
    const input = result.frozen.input as ChatEpisodeInput;
    expect(input.kind).toBe('chat');
    expect(input.workspaceSeed.files['/notes/a.md']).toEqual({ text: 'seed' });
    expect(input.workspaceSeed.truncated).toBeUndefined();
    expect(input.trigger.text).toBe('tell me more about layer two');
    expect(result.warnings).toEqual([]);
  });

  it('no snapshot: seeds an empty workspace and warns', () => {
    const result = buildPromoteResponse(baseChatCtx);
    const input = result.frozen.input as ChatEpisodeInput;
    expect(input.workspaceSeed).toEqual({ files: {}, totalBytes: 0 });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(/no workspace snapshot/i);
  });

  it('propagates a truncated snapshot onto the workspace seed', () => {
    const result = buildPromoteResponse({
      ...baseChatCtx,
      snapshot: { files: {}, totalBytes: 999999, truncated: true },
    });
    const input = result.frozen.input as ChatEpisodeInput;
    expect(input.workspaceSeed.truncated).toBe(true);
  });

  it('warns when the trigger prompt group ends mid tool-loop (stopReason toolUse)', () => {
    const loopUser: FreezeEpisodeTrace = {
      id: 'loop-user-row',
      inputMessages: [
        { role: 'user', content: 'what layers does the stack have?' },
        { role: 'assistant', content: [{ type: 'text', text: 'three layers...' }] },
        { role: 'user', content: 'read the readme and summarize it' },
      ],
      outputMessages: [
        {
          role: 'assistant',
          content: [{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: { path: '/README.md' } }],
          stopReason: 'toolUse',
          timestamp: t0.getTime(),
        },
      ],
      createdAt: t0,
      model: 'anthropic/claude-sonnet-4-5',
    };

    const result = buildPromoteResponse({
      triggerTraceId: 'loop-user-row',
      session: { agentName: 'chat', kind: 'chat', payload: null },
      traces: [priorTrace, loopUser],
      correction: null,
      snapshot: null,
    });

    expect(result.warnings.some((w) => /mid tool-loop/i.test(w))).toBe(true);
  });

  it('a correction still wins over the recorded output, and the workspace seed is still applied', () => {
    const result = buildPromoteResponse({
      ...baseChatCtx,
      correction: { text: 'the corrected answer' },
      snapshot: { files: {}, totalBytes: 0, truncated: false },
    });
    expect(result.frozen.expected).toEqual({ text: 'the corrected answer' });
  });
});

describe('buildPromoteResponse — workflow', () => {
  const workflowCtx: PromoteContext = {
    triggerTraceId: 'trace-1',
    session: { agentName: 'periodic-summary', kind: 'workflow', payload: { trigger: 'cron', payload: {} } },
    traces: [triggerTrace],
    correction: null,
    snapshot: null,
  };

  it('builds a workflow episode from session.payload, with an empty workspace seed when no snapshot', () => {
    const result = buildPromoteResponse(workflowCtx);
    const input = result.frozen.input as WorkflowEpisodeInput;
    expect(input.kind).toBe('workflow');
    expect(input.workflow).toBe('periodic-summary');
    expect(input.payload).toEqual({ trigger: 'cron', payload: {} });
    expect(input.workspaceSeed).toEqual({ files: {}, totalBytes: 0 });
    expect(result.warnings.some((w) => /no workspace snapshot/i.test(w))).toBe(true);
  });

  it('freezes a non-empty workspace seed when a workflow snapshot is provided', () => {
    const result = buildPromoteResponse({
      ...workflowCtx,
      snapshot: {
        files: { '/notes/a.md': { text: 'seed content' } },
        totalBytes: 12,
        truncated: false,
      },
    });
    const input = result.frozen.input as WorkflowEpisodeInput;
    expect(input.workspaceSeed).toEqual({
      files: { '/notes/a.md': { text: 'seed content' } },
      totalBytes: 12,
    });
    expect(result.warnings.some((w) => /no workspace snapshot/i.test(w))).toBe(false);
  });

  it('throws a 422 PromoteError when session.payload is null', () => {
    expect(() => buildPromoteResponse({ ...workflowCtx, session: { ...workflowCtx.session, payload: null } })).toThrow(
      PromoteError,
    );
    try {
      buildPromoteResponse({ ...workflowCtx, session: { ...workflowCtx.session, payload: null } });
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(PromoteError);
      expect((err as PromoteError).status).toBe(422);
    }
  });
});

describe('findTriggerPromptGroup', () => {
  it('locates the group containing the trigger row even when it names a mid-loop continuation row', () => {
    const loopUser: FreezeEpisodeTrace = {
      id: 'loop-user-row',
      inputMessages: [{ role: 'user', content: 'read the readme and summarize it' }],
      outputMessages: [
        { role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: {} }], stopReason: 'toolUse' },
      ],
      createdAt: t0,
      model: 'm',
    };
    const loopResultRow: FreezeEpisodeTrace = {
      id: 'loop-result-row',
      inputMessages: [
        ...loopUser.inputMessages,
        { role: 'assistant', content: [{ type: 'toolCall', id: 'call-1', name: 'Read', arguments: {} }] },
        { role: 'toolResult', toolCallId: 'call-1', content: 'contents' },
      ],
      outputMessages: [{ role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' }],
      createdAt: new Date(t0.getTime() + 1000),
      model: 'm',
    };

    const group = findTriggerPromptGroup([loopUser, loopResultRow], 'loop-user-row');
    expect(group?.rows.map((r) => r.id)).toEqual(['loop-user-row', 'loop-result-row']);
  });
});
