/**
 * The structured-output CONTRACT for the order-extraction workflow.
 * Flue typed results validate the LLM's answer against this valibot schema —
 * no prose parsing. Invariants:
 * every field carries confidence AND either a citation or explicit
 * 'inferred'; every gap carries the "why we need this to quote" reason.
 *
 * Deliberate deviation from the ticket's nested `verdict` sketch: the result
 * is FLAT ({ ..., quotable, summary }) so exactMatch partial credit
 * (fraction of expected top-level keys, see @ice-nine/feedback
 * exactMatchScore) scores each invariant independently — deterministic keys
 * (gaps, warnings, quotable) carry the pass threshold even when the
 * LLM-authored jobs' quotes/confidences drift; free-text summary is never
 * part of a fixture's expected value.
 */
import * as v from 'valibot';

const CitationSchema = v.object({
  doc: v.string(),
  locator: v.string(),
  quote: v.string(),
});

const FieldSchema = v.object({
  value: v.union([v.string(), v.number()]),
  confidence: v.pipe(v.number(), v.minValue(0), v.maxValue(1)),
  citation: v.union([CitationSchema, v.literal('inferred')]),
});

const JobSchema = v.object({
  id: v.string(),
  fields: v.object({
    format: FieldSchema,
    paper: FieldSchema,
    colorMode: FieldSchema,
    finish: FieldSchema,
    quantity: FieldSchema,
  }),
});

const GapSchema = v.object({
  field: v.string(),
  jobIds: v.array(v.string()),
  severity: v.picklist(['blocking', 'important']),
  reason: v.string(),
});

export const AgentExtractionSchema = v.object({
  jobs: v.array(JobSchema),
  gaps: v.array(GapSchema),
  quotable: v.boolean(),
  summary: v.string(),
});

export type Citation = v.InferOutput<typeof CitationSchema>;
export type ExtractionField = v.InferOutput<typeof FieldSchema>;
export type ExtractionJob = v.InferOutput<typeof JobSchema>;
export type ExtractionGap = v.InferOutput<typeof GapSchema>;
export type AgentExtraction = v.InferOutput<typeof AgentExtractionSchema>;

/** Filled in by WORKFLOW CODE (the deterministic validator), never the LLM. */
export interface ValidatorWarning {
  jobId: string;
  rule: string;
  detail: string;
}

export type ExtractionResult = AgentExtraction & { warnings: ValidatorWarning[] };

/**
 * Deterministic identity keys for the LLM's gaps, computed by WORKFLOW CODE
 * (never the model): `field:jobId+jobId:severity`, sorted. Golden fixtures
 * exact-match on THESE — a gap's identity is deterministic while its
 * `reason` prose (kept for humans on the review card) is not.
 */
export function gapKeysOf(gaps: ExtractionGap[]): string[] {
  return gaps
    .map((g) => `${g.field}:${[...g.jobIds].sort().join('+')}:${g.severity}`)
    .sort();
}
