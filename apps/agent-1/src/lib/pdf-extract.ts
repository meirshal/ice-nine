/**
 * Deterministic PDF text extraction — infra, not agent work. `unpdf` bundles a serverless PDF.js build that runs on
 * Workers (no DOM, no worker threads).
 */
import { extractText, getDocumentProxy } from 'unpdf';

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocumentProxy(bytes);
  const { text } = await extractText(doc, { mergePages: true });
  return typeof text === 'string' ? text : (text as string[]).join('\n');
}
