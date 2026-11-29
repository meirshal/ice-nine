/**
 * LLM-judge scoring for prose outputs. Prompt + model are PINNED — changing
 * either breaks score comparability across weeks. Bump deliberately and note
 * it in the eval report when you do.
 *
 * The judge now runs via Flue's typed-result prompting
 * (`session.prompt(prompt, { result: JudgeSchema })`): the
 * valibot schema IS the contract, so `buildJudgePrompt` no longer asks the
 * model to hand-format JSON, and `parseJudgeResponse`'s balanced-brace
 * scanning is retired — Flue validates the structured result itself. The
 * valibot schema + invocation live in `@ice-nine/feedback-runtime` (this
 * package stays Flue-free); only the rubric text stays here.
 *
 * `parseJudgeResponse` (the retired brace-scanning JSON parser) is gone —
 * its only callsite (`feedback-runtime/src/eval-run.ts`, T1's throwing stub)
 * was removed at T3 when `eval-run.ts` switched to the typed-result judge.
 *
 * `normalizeJudgeExpectedText` (live-caught fix): the judge must
 * compare LIKE-FOR-LIKE — text vs text, or canonical-JSON vs canonical-JSON.
 * `DatasetItem.expected` for a chat episode can be the raw archived
 * message-envelope array (e.g. `[{"role":"assistant","content":[{"type":
 * "text","text":"pineapple"}]}]`) while the replayed `actual` is plain text
 * (`session.prompt()`'s `reply.text`) — feeding the envelope array straight
 * into `buildJudgePrompt` made the judge score shape noise ("missing
 * structural metadata") instead of content, observed live as the same
 * correct answer scoring 0.95/0.92/0.65 across runs. Callers (`eval-run.ts`'s
 * `scoreCase`) run this over `expected` before invoking the judge whenever
 * the replayed output is `{ text }`; the `{ data }` (workflow) path is left
 * to `normalizeJson` (`./scoring`) instead, since both sides there are
 * already JSON-shaped and just need canonical (key-sorted) form.
 */
export const JUDGE_MODEL = 'anthropic/claude-haiku-4-5';

interface EnvelopeLike {
  role?: unknown;
  content?: unknown;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Exported (fresh-review round 2): eval-run's `{ data }` (workflow) scoring
 * path needs the same "is this archived envelopes rather than a comparable
 * value?" test — an archive-promoted workflow episode's `expected` is a raw
 * envelope array while the replayed actual is the workflow's structured
 * return, and judging those two shapes against each other is score noise. */
export function isMessageEnvelopeArray(value: unknown): value is EnvelopeLike[] {
  return Array.isArray(value) && value.length > 0 &&
    value.every((m) => isPlainObject(m) && 'role' in m && 'content' in m);
}

/** Extracts and joins `type: 'text'` content items from a message's
 * `content` field (string or content-part array). Mirrors the same
 * extraction pattern used in `./episode` and `./reassemble`, kept local
 * here to avoid a cross-module dependency for one small helper. */
function extractContentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((c): c is { type: 'text'; text: string } =>
        isPlainObject(c) && c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text)
      .join('\n');
  }
  return '';
}

/**
 * Normalizes an arbitrary `DatasetItem.expected` value into plain text
 * comparable to a replayed `{ text }` output. Rules, in order:
 *   1. Already a plain string → passed through unchanged.
 *   2. An array of message envelopes (objects with `role` + `content`) →
 *      extract + join the text content of `role: 'assistant'` messages
 *      only (the expected AGENT reply, not the user's prompt or tool
 *      chatter). Falls through to (4) if that yields no text (defensive —
 *      an envelope array with no assistant text is not a shape this
 *      function can meaningfully collapse to text).
 *   3. A human-correction object of the form `{ text: string, ... }` →
 *      its `.text`.
 *   4. Anything else (including the (2) fallback) → `JSON.stringify`, so
 *      at minimum both sides are textual rather than an object vs a
 *      string.
 */
export function normalizeJudgeExpectedText(expected: unknown): string {
  if (typeof expected === 'string') return expected;

  if (isMessageEnvelopeArray(expected)) {
    const assistantText = expected
      .filter((m) => m.role === 'assistant')
      .map((m) => extractContentText(m.content))
      .filter((t) => t.length > 0)
      .join('\n');
    if (assistantText.length > 0) return assistantText;
  } else if (isPlainObject(expected) && typeof expected.text === 'string') {
    return expected.text;
  }

  return JSON.stringify(expected);
}

export function buildJudgePrompt(expected: unknown, actual: unknown): string {
  // Render string values raw (no quotes), JSON.stringify others for clarity
  const expectedStr = typeof expected === 'string' ? expected : JSON.stringify(expected);
  const actualStr = typeof actual === 'string' ? actual : JSON.stringify(actual);

  return [
    'You are a strict evaluation judge. Compare the ACTUAL output of an AI agent',
    'against the EXPECTED output (what a human expert decided was correct).',
    'Score how well ACTUAL conveys the same decisions and content as EXPECTED.',
    'Penalize contradictions and omissions. Do NOT penalize wording differences.',
    '',
    'Below are the REAL outputs to evaluate. They may be very short — that is normal; evaluate them as-is.',
    '',
    '=== EXPECTED OUTPUT (ground truth) ===',
    expectedStr,
    '=== END EXPECTED ===',
    '',
    '=== ACTUAL OUTPUT (agent\'s answer) ===',
    actualStr,
    '=== END ACTUAL ===',
  ].join('\n');
}
