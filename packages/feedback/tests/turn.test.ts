import { describe, expect, it } from 'vitest';
import { pairTurnEvents } from '../src/turn';

const req = {
  type: 'turn_request' as const,
  turnId: 't1',
  purpose: 'agent' as const,
  model: 'anthropic/claude-sonnet-4-5',
  provider: 'anthropic',
  api: 'messages',
  input: {
    systemPrompt: 'You are helpful.',
    messages: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
    tools: [{ name: 'Read', description: 'read', parameters: {} }],
  },
};

const end = {
  type: 'turn_end' as const,
  turnId: 't1',
  purpose: 'agent' as const,
  message: { role: 'assistant', content: [{ type: 'text', text: 'hello' }] },
  toolResults: [],
};

describe('pairTurnEvents', () => {
  it('builds a TurnPayload from a request/end pair', () => {
    const p = pairTurnEvents(req, end);
    expect(p.systemInstructions).toBe('You are helpful.');
    expect(p.inputMessages).toEqual(req.input.messages);
    expect(p.outputMessages).toEqual([end.message]);
    expect(p.model).toBe('anthropic/claude-sonnet-4-5');
    expect(p.tokensIn).toBeUndefined();
    expect(p.tokensOut).toBeUndefined();
  });

  it('extracts tokensIn/tokensOut from the assistant envelope usage block', () => {
    const withUsage = {
      ...end,
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: 'hello' }],
        usage: { input: 100, output: 20, cacheRead: 5, cacheWrite: 3 },
      },
    };
    const p = pairTurnEvents(req, withUsage);
    // input + cacheRead + cacheWrite (same accounting as usageFromSavedStore)
    expect(p.tokensIn).toBe(108);
    expect(p.tokensOut).toBe(20);
  });

  it('appends tool results to outputMessages', () => {
    const withTools = {
      ...end,
      toolResults: [{ role: 'toolResult', toolCallId: 'c1', toolName: 'Read', content: [], isError: false }],
    };
    const p = pairTurnEvents(req, withTools);
    expect(p.outputMessages).toHaveLength(2);
  });

  it('throws on turnId mismatch', () => {
    expect(() => pairTurnEvents(req, { ...end, turnId: 'other' })).toThrow(/turnId/);
  });
});
