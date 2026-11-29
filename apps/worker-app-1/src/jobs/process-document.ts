/**
 * process-document -- example job that fetches a document from R2,
 * measures its size, and records the result in KV.
 *
 * Demonstrates:
 *   - R2 binding read path.
 *   - KV binding write path.
 *   - 128 KB queue message ceiling: payloads pass an R2 key, not the
 *     document body itself.
 */

import { z } from 'zod';
import { defineJob } from '../define-job';
import { logger } from '../logger';

export const processDocumentSchema = z.object({
  documentId: z.string().min(1),
  /** R2 object key. */
  objectKey: z.string().min(1),
  /** Optional TTL on the KV record (seconds). */
  ttlSeconds: z.number().int().positive().max(86_400).optional(),
});

export type ProcessDocumentPayload = z.infer<typeof processDocumentSchema>;

export const processDocument = defineJob({
  type: 'process-document',
  schema: processDocumentSchema,
  handler: async ({ payload, env }) => {
    logger.info('process-document: start', {
      data: { documentId: payload.documentId, objectKey: payload.objectKey },
    });

    const obj = await env.BUCKET.get(payload.objectKey);
    if (!obj) {
      // Throw -- the consumer will retry with exponential backoff and
      // eventually route to the DLQ.
      throw new Error(`process-document: object not found: ${payload.objectKey}`);
    }

    // Stream body to a byte length without buffering the whole thing in
    // memory beyond what the reader holds. R2 objects expose `size` on
    // the head metadata, so we prefer that and fall back to streaming.
    let bytes = obj.size;
    if (typeof bytes !== 'number') {
      const buf = await obj.arrayBuffer();
      bytes = buf.byteLength;
    }

    const kvKey = `document:${payload.documentId}`;
    const value = JSON.stringify({
      documentId: payload.documentId,
      objectKey: payload.objectKey,
      bytes,
      processedAt: new Date().toISOString(),
    });

    const putOpts: KVNamespacePutOptions = payload.ttlSeconds
      ? { expirationTtl: payload.ttlSeconds }
      : {};
    await env.KV.put(kvKey, value, putOpts);

    logger.info('process-document: complete', {
      data: { documentId: payload.documentId, bytes, kvKey },
    });
  },
});

export default processDocument;
