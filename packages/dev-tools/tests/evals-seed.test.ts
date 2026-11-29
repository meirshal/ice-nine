/**
 * Unit tests for `evals-seed`'s fixture validation.
 * Only the pure `validateFixture` builder is exercised here — `evalsSeed`
 * itself needs a live `DATABASE_URL` + Prisma connection and is out of
 * scope for a unit test.
 */
import { describe, expect, it } from 'vitest';
import { validateFixture } from '../src/commands/evals-seed.js';
import type { GoldenFixtureFile } from '@ice-nine/feedback';

const validV2: GoldenFixtureFile = {
  agentName: 'chat',
  name: 'golden',
  items: [
    {
      input: {
        kind: 'chat',
        v: 2,
        history: [],
        trigger: { text: 'hi' },
        model: 'anthropic/claude-sonnet-4-5',
        workspaceSeed: { files: {}, totalBytes: 0 },
      },
      expected: [{ role: 'assistant', content: [{ type: 'text', text: 'hi' }] }],
      scoringMode: 'llmJudge',
    },
  ],
};

describe('validateFixture', () => {
  it('passes a valid v2 episode through unchanged', () => {
    const result = validateFixture('chat-golden.json', validV2);
    expect(result.items[0]!.input).toEqual(validV2.items[0]!.input);
  });

  it('lifts a v1 turn-shape fixture item and inserts the lifted v2 shape', () => {
    const v1Fixture: GoldenFixtureFile = {
      agentName: 'chat',
      name: 'golden-v1',
      items: [
        {
          input: {
            systemInstructions: 'you are helpful',
            inputMessages: [{ role: 'user', content: 'say pineapple' }],
            model: 'anthropic/claude-sonnet-4-5',
          },
          expected: [{ role: 'assistant', content: [{ type: 'text', text: 'pineapple' }] }],
          scoringMode: 'llmJudge',
        },
      ],
    };

    const result = validateFixture('chat-golden-v1.json', v1Fixture);
    const input = result.items[0]!.input as { kind: string; v: number; trigger: { text: string } };
    expect(input.kind).toBe('chat');
    expect(input.v).toBe(2);
    expect(input.trigger.text).toBe('say pineapple');
  });

  it('fails loudly, naming the file, when an item is neither valid v2 nor liftable v1', () => {
    const badFixture: GoldenFixtureFile = {
      agentName: 'chat',
      name: 'golden-bad',
      items: [{ input: { garbage: true }, expected: null, scoringMode: 'llmJudge' }],
    };

    expect(() => validateFixture('chat-golden-bad.json', badFixture)).toThrow(/chat-golden-bad\.json/);
  });

  it('names the item index in the error message', () => {
    const badFixture: GoldenFixtureFile = {
      agentName: 'chat',
      name: 'golden-bad',
      items: [
        {
          input: {
            kind: 'chat',
            v: 2,
            history: [],
            trigger: { text: 'hi' },
            model: 'anthropic/claude-sonnet-4-5',
            workspaceSeed: { files: {}, totalBytes: 0 },
          },
          expected: [],
          scoringMode: 'llmJudge',
        },
        { input: { garbage: true }, expected: null, scoringMode: 'llmJudge' },
      ],
    };

    expect(() => validateFixture('mixed.json', badFixture)).toThrow(/item\[1\]/);
  });
});
