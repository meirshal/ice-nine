/**
 * Shared types for the sdlc CLI.
 */

export interface PulumiOutputs {
  /** Resolved preview slug (e.g. `preview-pr-42` or sanitized branch). */
  slug?: string;
  hyperdriveId?: string;
  r2BucketName?: string;
  r2UploadsBucketName?: string;
  kvId?: string;
  kvNamespaceId?: string;
  queueName?: string;
  dlqName?: string;
  routeDomain?: string;
  teamDomain?: string;
  apiAud?: string;
  /** Free-form passthrough. */
  [key: string]: unknown;
}

export interface DetectedChange {
  package: string;
  path: string;
  kind: 'app' | 'package' | 'infra' | 'root';
}

export interface DetectChangesResult {
  base: string;
  head: string;
  changed: DetectedChange[];
}

export interface NeonBranch {
  id: string;
  name: string;
  /** Pooled connection URL (for serverless / Hyperdrive). */
  connectionUriPooled?: string;
  /** Direct connection URL (for Prisma migrate). */
  connectionUri?: string;
  host?: string;
}

export const APPS = [
  'web-app-1',
  'api-app-1',
  'worker-app-1',
  'scheduler',
  // Flue-built: deployed from its flue build output with CLOUDFLARE_ENV set
  // at build time — see FLUE_APPS in lib/wrangler.ts.
  'agent-1',
] as const;

export type AppName = (typeof APPS)[number];
