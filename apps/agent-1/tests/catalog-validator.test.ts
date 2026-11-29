import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateJobs, type Catalog } from '../src/lib/catalog-validator';
import type { ExtractionJob } from '../src/lib/extraction-schema';

const catalog: Catalog = JSON.parse(
  readFileSync(join(__dirname, '..', 'fixtures', 'catalog.json'), 'utf8'),
);

function job(
  id: string,
  over: { format?: string; paper?: string; finish?: string; quantity?: number },
): ExtractionJob {
  const f = (value: string | number) => ({ value, confidence: 1, citation: 'inferred' as const });
  return {
    id,
    fields: {
      format: f(over.format ?? 'A5'),
      paper: f(over.paper ?? '150gsm silk coated'),
      colorMode: f('4/4'),
      finish: f(over.finish ?? 'none'),
      quantity: f(over.quantity ?? 100),
    },
  };
}

describe('validateJobs', () => {
  it('flags finish-min-gsm violations (soft-touch on 90gsm)', () => {
    const w = validateJobs(
      [job('J5', { paper: '90gsm uncoated bond', finish: 'soft-touch laminate', quantity: 1000 })],
      catalog,
    );
    expect(w).toEqual([expect.objectContaining({ jobId: 'J5', rule: 'finish-min-gsm' })]);
  });

  it('flags offset-min-run (A2 needs offset; qty below offset minimum)', () => {
    const w = validateJobs([job('J3', { format: 'A2', paper: '115gsm poster paper', quantity: 250 })], catalog);
    expect(w).toEqual([expect.objectContaining({ jobId: 'J3', rule: 'offset-min-run' })]);
  });

  it('flags press-fit when no press can run the format', () => {
    const w = validateJobs([job('X1', { format: 'A0', quantity: 10 })], catalog);
    expect(w).toEqual([expect.objectContaining({ jobId: 'X1', rule: 'press-fit' })]);
  });

  it('passes a clean offset-quantity job (A2 at 600) and a clean digital job', () => {
    expect(validateJobs([job('OK1', { format: 'A2', quantity: 600 })], catalog)).toEqual([]);
    expect(validateJobs([job('OK2', { format: 'A5', quantity: 900 })], catalog)).toEqual([]);
  });

  it('is resilient to unparsable paper/quantity (no gsm → no finish rule check)', () => {
    expect(validateJobs([job('U1', { paper: 'vinyl', finish: 'soft-touch laminate' })], catalog)).toEqual([]);
  });

  it('skips unknown formats without warning (extraction issue, not a rule violation)', () => {
    expect(validateJobs([job('U2', { format: 'weird-size' })], catalog)).toEqual([]);
  });

  it('warning order is deterministic regardless of LLM job ordering (exactMatch scoring key)', () => {
    const j5 = job('J5', { paper: '90gsm uncoated bond', finish: 'soft-touch laminate', quantity: 1000 });
    const j3 = job('J3', { format: 'A2', paper: '115gsm poster paper', quantity: 250 });
    const inOrder = validateJobs([j3, j5], catalog);
    const reversed = validateJobs([j5, j3], catalog);
    expect(reversed).toEqual(inOrder);
    expect(inOrder.map((w) => w.jobId)).toEqual(['J3', 'J5']);
  });
});
