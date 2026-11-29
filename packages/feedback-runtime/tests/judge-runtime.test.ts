import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { ResultUnavailableError } from '@flue/runtime';
import { JudgeError, JudgeSchema, judgeEpisode, type JudgeSession } from '../src/judge-runtime';

describe('JudgeSchema', () => {
  it('accepts a valid { score, notes } object', () => {
    const result = v.safeParse(JudgeSchema, { score: 0.8, notes: 'close enough' });
    expect(result.success).toBe(true);
  });

  it('rejects score below 0', () => {
    const result = v.safeParse(JudgeSchema, { score: -0.1, notes: 'x' });
    expect(result.success).toBe(false);
  });

  it('rejects score above 1', () => {
    const result = v.safeParse(JudgeSchema, { score: 1.1, notes: 'x' });
    expect(result.success).toBe(false);
  });

  it('rejects a missing notes field', () => {
    const result = v.safeParse(JudgeSchema, { score: 0.5 });
    expect(result.success).toBe(false);
  });

  it('accepts score at the boundaries 0 and 1', () => {
    expect(v.safeParse(JudgeSchema, { score: 0, notes: '' }).success).toBe(true);
    expect(v.safeParse(JudgeSchema, { score: 1, notes: '' }).success).toBe(true);
  });
});

describe('judgeEpisode', () => {
  it('returns the validated { score, notes } from a stubbed session', async () => {
    const session: JudgeSession = {
      async prompt() {
        return { data: { score: 0.9, notes: 'matches expected closely' } };
      },
    };
    const result = await judgeEpisode(session, { text: 'expected' }, { text: 'actual' });
    expect(result).toEqual({ score: 0.9, notes: 'matches expected closely', tokensUsed: 0 });
  });

  it('meters judge token spend from the response usage (incl. cache tokens)', async () => {
    const session: JudgeSession = {
      async prompt() {
        return {
          data: { score: 1, notes: 'ok' },
          usage: { input: 100, output: 20, cacheRead: 400, cacheWrite: 30 },
        };
      },
    };
    const result = await judgeEpisode(session, 'a', 'a');
    expect(result.tokensUsed).toBe(550);
  });

  it('passes a prompt built from expected/actual into session.prompt', async () => {
    let capturedPrompt = '';
    const session: JudgeSession = {
      async prompt(text) {
        capturedPrompt = text;
        return { data: { score: 1, notes: '' } };
      },
    };
    await judgeEpisode(session, { text: 'the expected answer' }, { text: 'the actual answer' });
    expect(capturedPrompt).toContain('the expected answer');
    expect(capturedPrompt).toContain('the actual answer');
  });

  it('maps ResultUnavailableError to JudgeError', async () => {
    const session: JudgeSession = {
      async prompt() {
        throw new ResultUnavailableError('agent never called finish/give_up', 'I could not determine a score.');
      },
    };
    await expect(judgeEpisode(session, {}, {})).rejects.toBeInstanceOf(JudgeError);
  });

  it('propagates non-ResultUnavailableError failures unchanged', async () => {
    const boom = new Error('network down');
    const session: JudgeSession = {
      async prompt() {
        throw boom;
      },
    };
    await expect(judgeEpisode(session, {}, {})).rejects.toBe(boom);
  });

  it('retries once on ResultUnavailableError (give-up) and succeeds on the second attempt', async () => {
    let callCount = 0;
    const session: JudgeSession = {
      async prompt() {
        callCount++;
        if (callCount === 1) {
          throw new ResultUnavailableError('agent never called finish/give_up', 'Haiku misread short value as template');
        }
        return { data: { score: 0.8, notes: 'succeeded on retry' } };
      },
    };
    const result = await judgeEpisode(session, 'pineapple', 'pineapple.');
    expect(result).toEqual({ score: 0.8, notes: 'succeeded on retry', tokensUsed: 0 });
    expect(callCount).toBe(2);
  });

  it('uses freshSession for the give-up retry when provided (does not re-prompt the polluted session)', async () => {
    const first: JudgeSession = {
      async prompt() {
        throw new ResultUnavailableError('agent never called finish/give_up', 'polluted');
      },
    };
    let retryUsed = false;
    const retry: JudgeSession = {
      async prompt() {
        retryUsed = true;
        return { data: { score: 1, notes: 'clean' } };
      },
    };
    const result = await judgeEpisode(first, 'a', 'a', { freshSession: async () => retry });
    expect(retryUsed).toBe(true);
    expect(result).toEqual({ score: 1, notes: 'clean', tokensUsed: 0 });
  });

  it('maps ResultUnavailableError to JudgeError after retry also fails', async () => {
    const session: JudgeSession = {
      async prompt() {
        throw new ResultUnavailableError('agent never called finish/give_up', 'Still misread after retry');
      },
    };
    await expect(judgeEpisode(session, {}, {})).rejects.toBeInstanceOf(JudgeError);
  });
});
