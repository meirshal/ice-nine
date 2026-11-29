/**
 * Tests for defineStructuredTool, including the zod → JSON Schema bridge.
 *
 * Flue's `ToolDefinition.parameters` is a raw JSON-Schema object on the wire.
 * Passing a zod schema directly type-checks (it satisfies
 * `Record<string, unknown>`) but serializes to an EMPTY
 * `{"type":"object","properties":{}}` — the deployed e2e agent confirmed the
 * model literally sees no parameters and improvises argument shapes. These
 * tests pin the behaviors that prevent that: a real JSON Schema on
 * `.parameters`, and zod validation inside `execute`.
 */
import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { defineStructuredTool } from '../../src/shared/define-structured-tool';
import { askUserQuestionTool } from '../../src/tools/ask-user-question';

describe('defineStructuredTool', () => {
  it('stringifies the structured return value', async () => {
    const tool = defineStructuredTool({
      name: 'Echo',
      description: 'returns the input',
      parameters: z.object({ value: z.string() }),
      execute: async ({ value }) => ({ ok: true, value }),
    });
    const raw = await tool.execute!({ value: 'hello' }, undefined as never);
    expect(JSON.parse(raw)).toEqual({ ok: true, value: 'hello' });
  });

  it('forwards the abort signal to the inner execute', async () => {
    let observed: AbortSignal | undefined;
    const tool = defineStructuredTool({
      name: 'Probe',
      description: 'inspects the signal',
      parameters: z.object({}),
      execute: async (_args, signal) => {
        observed = signal;
        return { ok: true };
      },
    });
    const ac = new AbortController();
    await tool.execute!({}, ac.signal);
    expect(observed).toBe(ac.signal);
  });
});

describe('defineStructuredTool wire schema', () => {
  const tool = defineStructuredTool({
    name: 'TestTool',
    description: 'test',
    parameters: z.object({
      name: z.string(),
      count: z.number().int().min(1),
      tags: z.array(z.string()).optional(),
    }),
    execute: async (args) => ({ echoed: args }),
  });

  it('exposes a plain JSON Schema object, not a zod schema', () => {
    const p = tool.parameters as Record<string, unknown>;
    expect(p.type).toBe('object');
    const props = p.properties as Record<string, { type?: string }>;
    expect(props.name?.type).toBe('string');
    expect(props.count?.type).toBe('integer');
    expect(props.tags?.type).toBe('array');
    expect(p.required).toEqual(['name', 'count']);
    // No zod internals or $schema meta key leaking onto the wire
    expect(p).not.toHaveProperty('_def');
    expect(p).not.toHaveProperty('$schema');
  });

  it('validates args and returns an { error } envelope for bad input', async () => {
    const out = JSON.parse(await tool.execute!({ name: 'x', count: 0 }, undefined as never));
    expect(out.error).toContain('Invalid arguments for TestTool');
    expect(out.error).toContain('count');
  });

  it('passes validated args through to execute', async () => {
    const out = JSON.parse(await tool.execute!({ name: 'x', count: 2 }, undefined as never));
    expect(out.echoed).toEqual({ name: 'x', count: 2 });
  });
});

describe('AskUserQuestion wire schema (the tool that exposed the bug)', () => {
  it('ships the nested questions[] schema the web-app-1 panel depends on', () => {
    const p = askUserQuestionTool().parameters as Record<string, any>;
    expect(p.type).toBe('object');
    expect(p.properties.questions.type).toBe('array');
    const q = p.properties.questions.items;
    expect(q.properties.question.type).toBe('string');
    expect(q.properties.multiSelect.type).toBe('boolean');
    expect(q.properties.options.type).toBe('array');
    expect(q.properties.options.items.properties.label.type).toBe('string');
    expect(q.required).toEqual(
      expect.arrayContaining(['question', 'header', 'multiSelect', 'options']),
    );
  });

  it('rejects the flat single-question shape the model improvised pre-fix', async () => {
    const out = JSON.parse(
      await askUserQuestionTool().execute!(
        { question: 'Which?', options: '[{"label":"A"}]', multiSelect: 'false' },
        undefined as never,
      ),
    );
    expect(out.error).toContain('Invalid arguments for AskUserQuestion');
  });
});
