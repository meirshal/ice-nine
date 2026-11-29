/**
 * Typed-result judge. Replaces prompt-and-parse
 * (`buildJudgePrompt` + the now-retired `parseJudgeResponse` brace-scanning)
 * with Flue's typed-result prompting: `session.prompt(prompt, { result:
 * JudgeSchema })` returns a validated `{ score, notes }` object directly —
 * no hand-rolled JSON parsing, no malformed-response edge cases to guard.
 *
 * The rubric text (`buildJudgePrompt`) stays in the pure `@ice-nine/feedback`
 * package (Flue-free); the valibot schema + the actual invocation live here,
 * since only this package depends on `@flue/runtime`/valibot.
 */
import * as v from 'valibot';
import { ResultUnavailableError } from '@flue/runtime';
import { buildJudgePrompt } from '@ice-nine/feedback';

/** `{ score: 0..1, notes: string }` — the judge's validated structured
 * output. `minValue`/`maxValue` VALIDATE, they do not clamp: a score outside
 * [0, 1] fails schema validation, which drives Flue's internal
 * finish/give_up retry loop (the model is asked again); if every retry keeps
 * failing, `session.prompt()` throws `ResultUnavailableError`, mapped below
 * to `JudgeError`. */
export const JudgeSchema = v.object({
  score: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  notes: v.string(),
});

export type JudgeResult = v.InferOutput<typeof JudgeSchema>;

/** Thrown when the judge model never produces a schema-valid result (Flue's
 * internal finish/give_up retry loop exhausted — `ResultUnavailableError`).
 * Callers (eval-run's judge-error path) catch this and record a zero score. */
export class JudgeError extends Error {
  constructor(cause: unknown) {
    super(`judge-error: ${cause instanceof Error ? cause.message : String(cause)}`);
    this.name = 'JudgeError';
    this.cause = cause;
  }
}

/** Minimal surface `judgeEpisode` needs from a `FlueSession` — matches
 * `FlueSession.prompt`'s typed-result overload structurally so tests can
 * stub it without a real Flue harness. */
export interface JudgeSession {
  prompt<S extends v.GenericSchema>(
    text: string,
    options: { result: S },
  ): PromiseLike<{
    data: v.InferOutput<S>;
    /** Present on real Flue `PromptResponse`s; optional so test stubs stay
     * minimal. Used to meter judge spend into the run's token budget
     * (agent-1's `EVAL_TOKEN_BUDGET` doc has always claimed "replay + judge
     * calls" — the judge half was unmetered until this field). */
    usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  }>;
}

/** `JudgeResult` + the judge call's own token spend (0 when the session
 * stub carries no usage). */
export type JudgeOutcome = JudgeResult & { tokensUsed: number };

function usageTokens(usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number }): number {
  if (!usage) return 0;
  return (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0) + (usage.output ?? 0);
}

export interface JudgeEpisodeOptions {
  /**
   * Obtain a CLEAN session for the one give-up retry. Required in production
   * (the failed attempt may have left partial dialogue on `session`). Test
   * stubs may omit this — retry reuses `session`.
   */
  freshSession?: () => Promise<JudgeSession> | JudgeSession;
}

/**
 * Scores a replayed episode's actual output against `expected` using the
 * typed-result judge. Maps Flue's `ResultUnavailableError` (thrown after the
 * internal finish/give_up retries are exhausted) to `JudgeError` so callers
 * have one exception type to catch regardless of failure cause.
 *
 * On give-up (ResultUnavailableError): retries ONCE via `opts.freshSession`
 * (or the same session if omitted) before mapping to JudgeError. Handles
 * cases where Haiku briefly misinterprets short values as template examples.
 */
export async function judgeEpisode(
  session: JudgeSession,
  expected: unknown,
  actual: unknown,
  opts?: JudgeEpisodeOptions,
): Promise<JudgeOutcome> {
  const prompt = buildJudgePrompt(expected, actual);
  let tokensUsed = 0;
  try {
    const response = await session.prompt(prompt, { result: JudgeSchema });
    tokensUsed += usageTokens(response.usage);
    return { ...response.data, tokensUsed };
  } catch (err) {
    if (err instanceof ResultUnavailableError) {
      // Retry once on give-up. Prefer a fresh session so the failed attempt's
      // partial dialogue cannot pollute the second try (fresh-review I3).
      try {
        const retrySession = opts?.freshSession ? await opts.freshSession() : session;
        const retryResponse = await retrySession.prompt(prompt, { result: JudgeSchema });
        tokensUsed += usageTokens(retryResponse.usage);
        return { ...retryResponse.data, tokensUsed };
      } catch (retryErr) {
        if (retryErr instanceof ResultUnavailableError) {
          throw new JudgeError(retryErr);
        }
        throw retryErr;
      }
    }
    throw err;
  }
}
