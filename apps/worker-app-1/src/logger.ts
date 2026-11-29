/**
 * Structured logger -- thin re-export over @ice-nine/common's logger so this
 * worker shares the same log shape as the rest of the monorepo.
 *
 * Usage:
 *   logger.info('job started', { data: { type, attempts } });
 *   logger.error('job failed', { data: { type }, error });
 */
export { logger } from '@ice-nine/common';
export type { LogMeta } from '@ice-nine/common';
