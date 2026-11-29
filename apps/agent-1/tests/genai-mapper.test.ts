import { describe, expect, it, vi } from 'vitest';
import { createGenAiMapperState, genAiSpansFromEvent } from '../src/observability';
import agentVersions from '../src/generated/agent-versions.json';

const chatPromptVersion = (agentVersions as Record<string, string>).chat ?? 'unversioned';

const turn = {
  type: 'turn' as const,
  turnId: 't1',
  purpose: 'agent',
  durationMs: 1200,
  model: 'claude-sonnet-4-5',
  provider: 'anthropic',
  usage: { input: 100, output: 40, cacheRead: 10, cacheWrite: 0, totalTokens: 150, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0042 } },
  stopReason: 'end_turn',
  isError: false,
  instanceId: 'conv-1',
};

describe('genAiSpansFromEvent', () => {
  it('maps a turn to a chat span with GenAI semconv', () => {
    const [span] = genAiSpansFromEvent(turn as never, createGenAiMapperState(), { captureContent: false });
    if (!span) throw new Error('expected a span');
    expect(span.name).toBe('chat claude-sonnet-4-5');
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'chat',
      'gen_ai.provider.name': 'anthropic',
      'gen_ai.request.model': 'claude-sonnet-4-5',
      'gen_ai.usage.input_tokens': 100,
      'gen_ai.usage.output_tokens': 40,
      'gen_ai.conversation.id': 'conv-1',
      'ice_nine.prompt_version': chatPromptVersion,
    });
    expect(span.endTimeMs - span.startTimeMs).toBe(1200);
    expect(span.attributes['gen_ai.input.messages']).toBeUndefined();
  });

  it('maps tool_call to execute_tool span with error status', () => {
    const [span] = genAiSpansFromEvent(
      { type: 'tool_call', toolName: 'Read', toolCallId: 'c1', isError: true, durationMs: 30, instanceId: 'conv-1' } as never,
      createGenAiMapperState(), { captureContent: false }
    );
    if (!span) throw new Error('expected a span');
    expect(span.name).toBe('execute_tool Read');
    expect(span.status).toBe('ERROR');
    expect(span.attributes['gen_ai.tool.call.id']).toBe('c1');
  });

  it('captures content only when enabled, joining turn_request input to the turn span', () => {
    const state = createGenAiMapperState();
    expect(genAiSpansFromEvent(
      { type: 'turn_request', turnId: 't1', purpose: 'agent', model: 'm', provider: 'anthropic', api: 'x', input: { messages: [{ role: 'user', content: 'hi' }] } } as never,
      state, { captureContent: true }
    )).toHaveLength(0);
    const [span] = genAiSpansFromEvent(turn as never, state, { captureContent: true });
    if (!span) throw new Error('expected a span');
    expect(typeof span.attributes['gen_ai.input.messages']).toBe('string');
    expect(span.attributes['gen_ai.input.messages']).toContain('hi');
  });

  it('ignores irrelevant events', () => {
    expect(genAiSpansFromEvent({ type: 'text_delta', text: 'x' } as never, createGenAiMapperState(), { captureContent: false })).toHaveLength(0);
  });

  it('pairs agent_start/agent_end into one invoke_agent chat span', () => {
    const state = createGenAiMapperState();
    const startSpy = vi.spyOn(Date, 'now').mockReturnValueOnce(1_000);
    expect(genAiSpansFromEvent(
      { type: 'agent_start', instanceId: 'conv-1' } as never,
      state, { captureContent: false }
    )).toHaveLength(0);
    startSpy.mockRestore();

    vi.spyOn(Date, 'now').mockReturnValueOnce(1_500);
    const [span] = genAiSpansFromEvent(
      { type: 'agent_end', messages: [], instanceId: 'conv-1' } as never,
      state, { captureContent: false }
    );
    if (!span) throw new Error('expected a span');
    expect(span.name).toBe('invoke_agent chat');
    expect(span.kind).toBe('INTERNAL');
    expect(span.status).toBe('OK');
    expect(span.startTimeMs).toBe(1_000);
    expect(span.endTimeMs).toBe(1_500);
    expect(span.attributes).toMatchObject({
      'gen_ai.operation.name': 'invoke_agent',
      'gen_ai.agent.name': 'chat',
      'gen_ai.conversation.id': 'conv-1',
      'ice_nine.prompt_version': chatPromptVersion,
    });
    expect(state.agentStart.has('conv-1')).toBe(false);
    vi.restoreAllMocks();
  });

  it('emits a zero-duration invoke_agent span when agent_end has no prior agent_start', () => {
    const [span] = genAiSpansFromEvent(
      { type: 'agent_end', messages: [], instanceId: 'conv-2' } as never,
      createGenAiMapperState(), { captureContent: false }
    );
    if (!span) throw new Error('expected a span');
    expect(span.name).toBe('invoke_agent chat');
    expect(span.startTimeMs).toBe(span.endTimeMs);
  });

  it('emits nothing for agent_end without instanceId', () => {
    expect(genAiSpansFromEvent(
      { type: 'agent_end', messages: [] } as never,
      createGenAiMapperState(), { captureContent: false }
    )).toHaveLength(0);
  });

  it('agent_start without instanceId records nothing and returns []', () => {
    const state = createGenAiMapperState();
    expect(genAiSpansFromEvent({ type: 'agent_start' } as never, state, { captureContent: false })).toHaveLength(0);
    expect(state.agentStart.size).toBe(0);
  });
});
