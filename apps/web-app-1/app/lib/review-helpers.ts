/**
 * Pure presentation logic for the /review card — kept out of the
 * route module so it's unit-testable without a loader context.
 */
export interface ReviewFieldShape {
  value: string | number;
  confidence: number;
  citation: { doc: string; locator: string; quote: string } | 'inferred';
}
export interface ReviewJobShape {
  id: string;
  fields: Record<string, ReviewFieldShape>;
}
export interface ReviewResultShape {
  jobs: ReviewJobShape[];
  gaps: Array<{ field: string; jobIds: string[]; severity: 'blocking' | 'important'; reason: string }>;
  warnings: Array<{ jobId: string; rule: string; detail: string }>;
  quotable: boolean;
  summary: string;
}

/**
 * Deterministic date rendering for SSR'd routes. `toLocaleString()` differs
 * between the Worker (UTC/ICU build) and the browser (user locale/timezone),
 * which is a React hydration text mismatch — live-caught on /review, where
 * errors #418/#423 left the hydrated tree only intermittently interactive.
 * Formatting from the ISO string keeps server and client byte-identical.
 */
export function formatUtc(value: string | Date): string {
  const iso = (value instanceof Date ? value : new Date(value)).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;
}

export function confidenceTone(confidence: number): 'high' | 'medium' | 'low' {
  if (confidence >= 0.9) return 'high';
  if (confidence >= 0.7) return 'medium';
  return 'low';
}

/** Fields that require explicit operator acknowledgment (or an edit) before
 * the page-level Approve is allowed. */
export function lowConfidenceFields(
  result: Pick<ReviewResultShape, 'jobs'>,
  threshold = 0.8,
): Array<{ jobId: string; field: string }> {
  const out: Array<{ jobId: string; field: string }> = [];
  for (const job of result.jobs) {
    for (const [field, f] of Object.entries(job.fields)) {
      if (f.confidence < threshold) out.push({ jobId: job.id, field });
    }
  }
  return out;
}
