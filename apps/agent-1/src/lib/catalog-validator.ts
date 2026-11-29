/**
 * Deterministic order-validation rules — the "rules compute, the
 * agent extracts and explains" half of the deterministic/LLM split.
 * Pure: no bindings, no Flue, unit-testable in Node.
 *
 * Rules (all driven by fixtures/catalog.json):
 *   finish-min-gsm — finish requires a minimum paper weight
 *   press-fit      — no press sheet size fits the format
 *   offset-min-run — format forces the offset press but quantity is below
 *                    its minimum economic run
 */
import type { ExtractionJob, ValidatorWarning } from './extraction-schema';

export interface Catalog {
  presses: Array<{ id: string; name: string; maxFormat: string; minRun: number; maxRun: number }>;
  formatRank: string[];
  finishRules: Array<{ finish: string; minGsm: number }>;
}

function gsmOf(paper: string): number | null {
  const m = /(\d+)\s*gsm/i.exec(paper);
  return m ? Number(m[1]) : null;
}

function rank(catalog: Catalog, format: string): number {
  return catalog.formatRank.indexOf(format);
}

export function validateJobs(jobs: ExtractionJob[], catalog: Catalog): ValidatorWarning[] {
  const warnings: ValidatorWarning[] = [];
  const digital = catalog.presses.find((p) => p.id === 'digital');
  const offset = catalog.presses.find((p) => p.id === 'offset');

  for (const job of jobs) {
    const paper = String(job.fields.paper.value);
    const finish = String(job.fields.finish.value).toLowerCase();
    const format = String(job.fields.format.value);
    const quantity = Number(job.fields.quantity.value);

    const gsm = gsmOf(paper);
    const finishRule = catalog.finishRules.find((r) => finish.includes(r.finish));
    if (finishRule && gsm !== null && gsm < finishRule.minGsm) {
      warnings.push({
        jobId: job.id,
        rule: 'finish-min-gsm',
        detail: `${finishRule.finish} requires ${finishRule.minGsm}gsm+; ${paper} is ${gsm}gsm`,
      });
    }

    const fr = rank(catalog, format);
    if (fr === -1) continue; // unknown format string — extraction issue, not a rule violation
    const fitsDigital = digital ? fr <= rank(catalog, digital.maxFormat) : false;
    const fitsOffset = offset ? fr <= rank(catalog, offset.maxFormat) : false;

    if (!fitsDigital && !fitsOffset) {
      warnings.push({
        jobId: job.id,
        rule: 'press-fit',
        detail: `no press can run ${format} (largest sheet: ${offset?.maxFormat ?? 'n/a'})`,
      });
      continue;
    }
    if (!fitsDigital && fitsOffset && offset && Number.isFinite(quantity) && quantity < offset.minRun) {
      warnings.push({
        jobId: job.id,
        rule: 'offset-min-run',
        detail: `${format} exceeds ${digital?.maxFormat ?? 'digital'} so it must run offset, but ${quantity} is below the offset minimum run of ${offset.minRun}`,
      });
    }
  }
  // Deterministic order regardless of how the LLM ordered `jobs` (fresh-eyes
  // F3): `warnings` is an exactMatch scoring key and exactMatchScore compares
  // arrays positionally — job-iteration order would make a semantically
  // perfect but reordered extraction fail the key. Same contract as gapKeys.
  return warnings.sort(
    (a, b) => a.jobId.localeCompare(b.jobId) || a.rule.localeCompare(b.rule),
  );
}
