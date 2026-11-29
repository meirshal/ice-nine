/**
 * Regenerates fixtures/print-rfq/order.extracted.txt from order.pdf using the
 * same unpdf path the workflow's pre-step runs. Committed so replay episodes
 * never depend on the parser re-running identically. Run after
 * generate-order-pdf.mjs; commit the output.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { extractText, getDocumentProxy } from 'unpdf';

const bytes = readFileSync(new URL('../fixtures/print-rfq/order.pdf', import.meta.url));
const doc = await getDocumentProxy(new Uint8Array(bytes));
const { text } = await extractText(doc, { mergePages: true });
const out = typeof text === 'string' ? text : text.join('\n');
writeFileSync(new URL('../fixtures/print-rfq/order.extracted.txt', import.meta.url), out);
console.log(out);
