/**
 * Regression tests for the AskUserQuestion event guard, using argument
 * shapes captured VERBATIM from the deployed e2e agent
 * (ice-nine-agent-1-e2e, 2026-07-09). Two shapes matter:
 *
 * 1. The flat, string-typed shape the model improvised when the tool's
 *    wire schema was empty (the agent-tools zod→JSON-Schema bug). The
 *    panel must NOT render for this — it falls through to plain text.
 * 2. The nested questions[] shape the model produces now that the real
 *    schema ships. The panel must render for this.
 */
import { describe, expect, it } from 'vitest';
import { parseAskUserQuestions } from '../app/lib/agent-events';

describe('parseAskUserQuestions', () => {
  it('accepts the post-fix nested shape captured from the live agent', () => {
    const event = {
      type: 'tool_start',
      toolName: 'AskUserQuestion',
      args: {
        questions: [
          {
            question: 'Which pizza topping do you prefer?',
            header: '🍕 Pizza',
            multiSelect: false,
            options: [
              { label: 'Pepperoni', description: 'Classic savory, slightly spicy cured meat' },
              { label: 'Mushrooms', description: 'Earthy, hearty, and delicious' },
            ],
          },
        ],
      },
    };
    const questions = parseAskUserQuestions(event);
    expect(questions).not.toBeNull();
    expect(questions![0]!.multiSelect).toBe(false);
    expect(questions![0]!.options).toHaveLength(2);
  });

  it('rejects the pre-fix flat improvised shape captured from the live agent', () => {
    const event = {
      type: 'tool_start',
      toolName: 'AskUserQuestion',
      args: {
        question: 'Which pizza topping do you prefer?',
        options: '[{"label": "🍄 Mushrooms"}, {"label": "🍕 Pepperoni"}]',
        multiSelect: 'false',
      },
    };
    expect(parseAskUserQuestions(event)).toBeNull();
  });

  it('rejects other tools and other event types', () => {
    expect(
      parseAskUserQuestions({ type: 'tool_start', toolName: 'Read', args: { questions: [] } }),
    ).toBeNull();
    expect(
      parseAskUserQuestions({ type: 'text_delta', toolName: 'AskUserQuestion', args: {} }),
    ).toBeNull();
    expect(parseAskUserQuestions({ type: 'tool_start', toolName: 'AskUserQuestion' })).toBeNull();
  });
});
