/**
 * Operator per-field edits, applied immutably onto an ExtractionResult-shaped
 * object (order-extraction review gate). Structural types only — api-app-1 doesn't
 * import agent-1's modules, so the shape is mirrored here.
 */
export interface Correction {
  jobId: string;
  field: string;
  value: string | number;
}

interface FieldShape {
  value: string | number;
  confidence?: number;
  citation?: unknown;
  [k: string]: unknown;
}
interface JobShape {
  id: string;
  fields: Record<string, FieldShape>;
  [k: string]: unknown;
}
export interface ExtractionResultShape {
  jobs: JobShape[];
  [k: string]: unknown;
}

/**
 * Returns a NEW result with each corrected field's value replaced and stamped
 * with operator provenance: the human's decision is authoritative
 * (`confidence: 1`) and its source is the review gate, not a document —
 * downstream consumers of an approved review read `result` alone as the
 * single source of truth (the raw agent value stays recoverable via the
 * review row's `corrections`).
 */
export function applyCorrections(
  result: ExtractionResultShape,
  corrections: Correction[],
): ExtractionResultShape {
  return {
    ...result,
    jobs: result.jobs.map((job) => {
      const edits = corrections.filter((c) => c.jobId === job.id && job.fields[c.field]);
      if (edits.length === 0) return job;
      const fields = { ...job.fields };
      for (const edit of edits) {
        fields[edit.field] = {
          ...fields[edit.field],
          value: edit.value,
          confidence: 1,
          citation: { doc: 'operator', locator: 'review-gate', quote: String(edit.value) },
        };
      }
      return { ...job, fields };
    }),
  };
}

/**
 * Low-confidence fields the operator has neither edited nor may silently
 * approve. Threshold matches web-app-1's review-helpers (0.8). Enforced
 * SERVER-SIDE: the UI's disabled button is convenience, this is the gate.
 */
export function lowConfidenceUnresolved(
  result: ExtractionResultShape,
  corrections: Correction[],
  threshold = 0.8,
): Array<{ jobId: string; field: string }> {
  const unresolved: Array<{ jobId: string; field: string }> = [];
  for (const job of result.jobs) {
    for (const [field, f] of Object.entries(job.fields)) {
      const edited = corrections.some((c) => c.jobId === job.id && c.field === field);
      if (typeof f.confidence === 'number' && f.confidence < threshold && !edited) {
        unresolved.push({ jobId: job.id, field });
      }
    }
  }
  return unresolved;
}
