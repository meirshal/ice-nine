import { describe, expect, it } from 'vitest';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { ORDER_PDF_BASE64 } from '../src/generated/order-pdf.b64';

const FIX = join(__dirname, '..', 'fixtures');

describe('print-rfq fixtures', () => {
  it('order.pdf stays under the 64 KiB workspace-seed file cap', () => {
    expect(statSync(join(FIX, 'print-rfq', 'order.pdf')).size).toBeLessThan(65536);
  });

  it('base64 module matches the committed binary', () => {
    const bytes = readFileSync(join(FIX, 'print-rfq', 'order.pdf'));
    expect(Buffer.from(ORDER_PDF_BASE64, 'base64').equals(bytes)).toBe(true);
  });

  it('catalog.json parses and has the three rule groups', () => {
    const catalog = JSON.parse(readFileSync(join(FIX, 'catalog.json'), 'utf8'));
    expect(catalog.presses).toHaveLength(2);
    expect(catalog.formatRank).toContain('SRA3');
    expect(catalog.finishRules.length).toBeGreaterThan(0);
  });

  it('email carries the corrections that must win over the PDF', () => {
    const email = readFileSync(join(FIX, 'print-rfq', 'order-email.md'), 'utf8');
    expect(email).toContain('250 copies');
    expect(email).toContain('MATT lamination');
    expect(email).toMatch(/artwork dimensions or bleed/);
  });
});
