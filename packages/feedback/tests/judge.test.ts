import { describe, expect, it } from 'vitest';
import { buildJudgePrompt, normalizeJudgeExpectedText } from '../src/judge';

describe('normalizeJudgeExpectedText', () => {
  it('passes a plain string through unchanged', () => {
    expect(normalizeJudgeExpectedText('the answer is yes')).toBe('the answer is yes');
  });

  it('extracts + joins assistant text content from a message-envelope array (live-caught defect)', () => {
    const expected = [
      { role: 'assistant', content: [{ type: 'text', text: 'pineapple' }] },
    ];
    expect(normalizeJudgeExpectedText(expected)).toBe('pineapple');
  });

  it('joins multiple assistant text items and multiple assistant messages, ignoring non-text content', () => {
    const expected = [
      { role: 'user', content: [{ type: 'text', text: 'what fruit?' }] },
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'hmm' },
          { type: 'text', text: 'pineapple' },
        ],
      },
      { role: 'toolResult', toolCallId: 'x', toolName: 'y', content: [{ type: 'text', text: 'irrelevant' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'is my answer' }] },
    ];
    expect(normalizeJudgeExpectedText(expected)).toBe('pineapple\nis my answer');
  });

  it('extracts .text from a human-correction object of arbitrary JSON shape', () => {
    expect(normalizeJudgeExpectedText({ text: 'corrected answer' })).toBe('corrected answer');
  });

  it('falls back to JSON.stringify for non-message, non-{text} shapes', () => {
    const expected = { foo: 'bar', n: 1 };
    expect(normalizeJudgeExpectedText(expected)).toBe(JSON.stringify(expected));
  });

  it('falls back to JSON.stringify for an envelope array with no assistant text (defensive)', () => {
    const expected = [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }];
    expect(normalizeJudgeExpectedText(expected)).toBe(JSON.stringify(expected));
  });
});

describe('buildJudgePrompt', () => {
  it('embeds both payloads with unambiguous delimiters', () => {
    const p = buildJudgePrompt({ text: 'expected' }, { text: 'actual' });
    expect(p).toContain('=== EXPECTED OUTPUT (ground truth) ===');
    expect(p).toContain('=== END EXPECTED ===');
    expect(p).toContain('=== ACTUAL OUTPUT (agent\'s answer) ===');
    expect(p).toContain('=== END ACTUAL ===');
  });

  it('renders string values raw without JSON quotes', () => {
    const p = buildJudgePrompt('expected text', 'actual text');
    expect(p).toContain('expected text');
    expect(p).toContain('actual text');
    // JSON.stringify would add quotes; verify they're not there
    expect(p).not.toContain('"expected text"');
    expect(p).not.toContain('"actual text"');
  });

  it('JSON.stringifies non-string values for clarity', () => {
    const p = buildJudgePrompt({ x: 1 }, { y: 2 });
    expect(p).toContain('{"x":1}');
    expect(p).toContain('{"y":2}');
  });

  it('does not instruct the model to hand-format JSON (typed-result judge owns the contract now)', () => {
    const p = buildJudgePrompt({ text: 'expected' }, { text: 'actual' });
    expect(p).not.toContain('Respond with ONLY this JSON');
    expect(p).not.toContain('{"score":');
  });
});
