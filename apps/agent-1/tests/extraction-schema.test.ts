import { describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { AgentExtractionSchema, gapKeysOf } from '../src/lib/extraction-schema';

const goodField = {
  value: 'A2',
  confidence: 1,
  citation: { doc: 'order.pdf', locator: 'row J3', quote: 'A2' },
};
const goodJob = {
  id: 'J3',
  fields: {
    format: goodField,
    paper: goodField,
    colorMode: goodField,
    finish: goodField,
    quantity: { ...goodField, value: 250 },
  },
};

describe('AgentExtractionSchema', () => {
  it('accepts a well-formed extraction', () => {
    const r = v.safeParse(AgentExtractionSchema, {
      jobs: [goodJob],
      gaps: [{ field: 'artwork', jobIds: ['J3'], severity: 'blocking', reason: 'no final artwork dimensions' }],
      quotable: false,
      summary: 'blocked on artwork',
    });
    expect(r.success).toBe(true);
  });

  it("accepts citation: 'inferred'", () => {
    const r = v.safeParse(AgentExtractionSchema, {
      jobs: [{ ...goodJob, fields: { ...goodJob.fields, paper: { ...goodField, citation: 'inferred' } } }],
      gaps: [],
      quotable: true,
      summary: 'ok',
    });
    expect(r.success).toBe(true);
  });

  it('rejects confidence outside 0..1 and unknown severities', () => {
    expect(
      v.safeParse(AgentExtractionSchema, {
        jobs: [{ ...goodJob, fields: { ...goodJob.fields, format: { ...goodField, confidence: 1.5 } } }],
        gaps: [],
        quotable: true,
        summary: 'x',
      }).success,
    ).toBe(false);
    expect(
      v.safeParse(AgentExtractionSchema, {
        jobs: [],
        gaps: [{ field: 'x', jobIds: [], severity: 'meh', reason: 'y' }],
        quotable: true,
        summary: 'x',
      }).success,
    ).toBe(false);
  });

  it('gapKeysOf produces sorted deterministic identities', () => {
    expect(
      gapKeysOf([
        { field: 'paper', jobIds: ['J7'], severity: 'important', reason: 'whatever prose' },
        { field: 'artwork', jobIds: ['J9', 'J3'], severity: 'blocking', reason: 'other prose' },
      ]),
    ).toEqual(['artwork:J3+J9:blocking', 'paper:J7:important']);
  });

  it('rejects a job missing one of the five fields', () => {
    const { quantity: _dropped, ...partial } = goodJob.fields;
    expect(
      v.safeParse(AgentExtractionSchema, {
        jobs: [{ id: 'J1', fields: partial }],
        gaps: [],
        quotable: true,
        summary: 'x',
      }).success,
    ).toBe(false);
  });
});
