import { describe, expect, it } from 'vitest';
import { eventFeed, runOutcome } from '../app/lib/run-progress';

describe('runOutcome', () => {
  it('classifies terminal states the polling loop must not re-poll (Q1)', () => {
    expect(runOutcome({ status: 'completed', isError: false })).toBe('completed');
    expect(runOutcome({ status: 'completed', isError: true })).toBe('error');
    expect(runOutcome({ status: 'errored' })).toBe('error');
    expect(runOutcome({ isError: true })).toBe('error');
    expect(runOutcome({ status: 'active' })).toBe('running');
    expect(runOutcome({})).toBe('running');
  });
});

describe('eventFeed', () => {
  it('maps logs, tools, thinking and turn ends; drops noise', () => {
    const feed = eventFeed([
      { type: 'run_start', eventIndex: 0 },
      { type: 'log', eventIndex: 1, message: 'order_extraction.start' },
      { type: 'log', eventIndex: 2, message: 'order_extraction.seeded_fixtures' },
      { type: 'thinking_start', eventIndex: 3 },
      { type: 'thinking_delta', eventIndex: 4, delta: 'Let me read the docs.' },
      { type: 'thinking_start', eventIndex: 5 },
      { type: 'tool_execution_start', eventIndex: 6, toolName: 'Read', args: { file_path: '/order-email.md' } },
      { type: 'message_update', eventIndex: 7 },
      { type: 'turn_end', eventIndex: 8 },
    ]);
    expect(feed).toEqual([
      { key: 'e1', kind: 'phase', label: 'Run started' },
      { key: 'e2', kind: 'phase', label: 'Workspace seeded from committed fixtures' },
      // consecutive thinking segments collapse into one item, tokens kept
      { key: 'e3', kind: 'thinking', label: 'Thinking…', detail: 'Let me read the docs.' },
      { key: 'e6', kind: 'tool', label: 'Read /order-email.md' },
      { key: 'e8', kind: 'turn', label: 'Model turn completed' },
    ]);
  });

  it('streams thinking deltas into detail and prefers thinking_end content', () => {
    const feed = eventFeed([
      { type: 'thinking_start', eventIndex: 0 },
      { type: 'thinking_delta', eventIndex: 1, delta: 'partial tok' },
      { type: 'thinking_delta', eventIndex: 2, delta: 'ens…' },
      { type: 'thinking_end', eventIndex: 3, content: 'Full authoritative segment.' },
      { type: 'thinking_start', eventIndex: 4 },
      { type: 'thinking_delta', eventIndex: 5, delta: 'second segment streaming' },
    ]);
    expect(feed).toEqual([
      {
        key: 'e0',
        kind: 'thinking',
        label: 'Thinking…',
        detail: 'Full authoritative segment.\n\nsecond segment streaming',
      },
    ]);
  });

  it('a tool call between thinking segments starts a new thinking item', () => {
    const feed = eventFeed([
      { type: 'thinking_start', eventIndex: 0 },
      { type: 'thinking_end', eventIndex: 1, content: 'first' },
      { type: 'tool_execution_start', eventIndex: 2, toolName: 'Read', args: { file_path: '/x' } },
      { type: 'thinking_start', eventIndex: 3 },
      { type: 'thinking_end', eventIndex: 4, content: 'second' },
    ]);
    expect(feed.map((i) => [i.kind, i.detail ?? i.label])).toEqual([
      ['thinking', 'first'],
      ['tool', 'Read /x'],
      ['thinking', 'second'],
    ]);
  });

  it('passes through unknown log messages verbatim and tools without args', () => {
    const feed = eventFeed([
      { type: 'log', eventIndex: 0, message: 'custom.thing' },
      { type: 'tool_execution_start', eventIndex: 1, toolName: 'TodoWrite' },
    ]);
    expect(feed).toEqual([
      { key: 'e0', kind: 'phase', label: 'custom.thing' },
      { key: 'e1', kind: 'tool', label: 'TodoWrite' },
    ]);
  });
});
