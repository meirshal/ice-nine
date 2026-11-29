/**
 * R2 bucket emptying for preview teardown.
 *
 * R2 refuses to delete a non-empty bucket (409, code 10008), so `pulumi
 * destroy` fails for any preview whose e2e run actually stored objects
 * (recordings, audio chunks, transcripts). Wrangler has no recursive
 * delete, so this goes through the Cloudflare REST API with the same
 * CLOUDFLARE_API_TOKEN CI already holds.
 *
 * Missing bucket (10006) is fine — teardown is idempotent.
 */

import { logger } from './logger.js';

const API = 'https://api.cloudflare.com/client/v4';

interface ListResponse {
  success: boolean;
  errors?: Array<{ code: number; message: string }>;
  result?: Array<{ key: string }>;
  result_info?: { cursors?: { after?: string } };
}

export async function emptyR2Bucket(bucketName: string): Promise<void> {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    throw new Error('emptyR2Bucket: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required');
  }
  const headers = { authorization: `Bearer ${token}` };
  const base = `${API}/accounts/${accountId}/r2/buckets/${bucketName}`;

  let deleted = 0;
  for (;;) {
    const listRes = await fetch(`${base}/objects?per_page=500`, { headers });
    const list = (await listRes.json()) as ListResponse;
    if (!list.success) {
      if (list.errors?.some((e) => e.code === 10006)) {
        logger.info('emptyR2Bucket: bucket does not exist, nothing to empty', {
          bucket: bucketName,
        });
        return;
      }
      throw new Error(
        `emptyR2Bucket: list failed for ${bucketName}: ${JSON.stringify(list.errors)}`,
      );
    }
    const keys = (list.result ?? []).map((o) => o.key);
    if (keys.length === 0) break;
    for (const key of keys) {
      const del = await fetch(`${base}/objects/${encodeURIComponent(key)}`, {
        method: 'DELETE',
        headers,
      });
      if (!del.ok) {
        throw new Error(`emptyR2Bucket: delete ${key} failed: ${del.status}`);
      }
      deleted++;
    }
  }
  logger.info('emptyR2Bucket: bucket emptied', { bucket: bucketName, deleted });
}
