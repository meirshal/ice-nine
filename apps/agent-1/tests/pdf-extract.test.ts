import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { extractPdfText } from '../src/lib/pdf-extract';

describe('extractPdfText', () => {
  it('extracts every job row from the fixture PDF', async () => {
    const bytes = readFileSync(join(__dirname, '..', 'fixtures', 'print-rfq', 'order.pdf'));
    const text = await extractPdfText(new Uint8Array(bytes));
    for (const job of ['J1', 'J2', 'J3', 'J4', 'J5', 'J6', 'J7', 'J8']) {
      expect(text).toContain(job);
    }
    expect(text).toContain('350gsm gloss board');
    expect(text).toContain('house stock');
    expect(text).toContain('soft-touch laminate');
  });
});
