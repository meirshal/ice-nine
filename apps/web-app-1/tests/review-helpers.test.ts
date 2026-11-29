import { describe, expect, it } from 'vitest';
import { confidenceTone, formatUtc, lowConfidenceFields } from '../app/lib/review-helpers';

const result = {
  jobs: [
    {
      id: 'J1',
      fields: {
        format: { value: 'A2', confidence: 1, citation: 'inferred' as const },
        paper: { value: '', confidence: 0, citation: 'inferred' as const },
        quantity: { value: 250, confidence: 0.9, citation: 'inferred' as const },
      },
    },
  ],
};

describe('review helpers', () => {
  it('formatUtc is deterministic regardless of host timezone/locale', () => {
    expect(formatUtc('2026-07-24T07:30:07.802Z')).toBe('2026-07-24 07:30 UTC');
    expect(formatUtc(new Date('2026-07-24T07:30:07.802Z'))).toBe('2026-07-24 07:30 UTC');
  });

  it('classifies confidence tones', () => {
    expect(confidenceTone(1)).toBe('high');
    expect(confidenceTone(0.9)).toBe('high');
    expect(confidenceTone(0.7)).toBe('medium');
    expect(confidenceTone(0.4)).toBe('low');
  });

  it('finds fields below the acknowledgment threshold', () => {
    expect(lowConfidenceFields(result)).toEqual([{ jobId: 'J1', field: 'paper' }]);
  });

  it('respects a custom threshold', () => {
    expect(lowConfidenceFields(result, 0.95)).toEqual([
      { jobId: 'J1', field: 'paper' },
      { jobId: 'J1', field: 'quantity' },
    ]);
  });
});
