/**
 * Helper to create an R2 bucket with optional CORS rules and a lifecycle rule that expires
 * objects under a `temp/` prefix.
 *
 */
import * as cloudflare from '@pulumi/cloudflare';
import * as pulumi from '@pulumi/pulumi';

export interface CreateR2BucketArgs {
  /** Cloudflare account ID. */
  accountId: pulumi.Input<string>;
  /** Pulumi resource name (and final R2 bucket name unless `bucketName` is supplied). */
  name: string;
  /** Override the bucket's CF-visible name. Defaults to `name`. */
  bucketName?: string;
  /**
   * R2 storage location: `"apac" | "eeur" | "enam" | "weur" | "wnam" | "oc"`.
   * Honored only on first creation.
   */
  location?: pulumi.Input<string>;
  /** `"Standard"` (default) or `"InfrequentAccess"`. */
  storageClass?: pulumi.Input<string>;
  /**
   * Origins allowed for browser CORS. If omitted, no CORS rule is created (server-only bucket).
   * Example: `['https://*.example.com', 'http://localhost:8787']`.
   */
  corsAllowedOrigins?: string[];
  /**
   * Whether to install a lifecycle rule expiring objects under `temp/` after N days.
   * Default: `7`. Set to `0` or omit to skip.
   */
  tempPrefixExpiryDays?: number;
}

export interface R2BucketResult {
  bucket: cloudflare.R2Bucket;
  cors?: cloudflare.R2BucketCors;
  lifecycle?: cloudflare.R2BucketLifecycle;
}

/**
 * Create an R2 bucket, optionally with CORS + a `temp/` prefix lifecycle expiration rule.
 */
export function createR2Bucket(args: CreateR2BucketArgs): R2BucketResult {
  const finalName = args.bucketName ?? args.name;

  const bucket = new cloudflare.R2Bucket(args.name, {
    accountId: args.accountId,
    name: finalName,
    location: args.location,
    storageClass: args.storageClass,
  });

  let cors: cloudflare.R2BucketCors | undefined;
  if (args.corsAllowedOrigins && args.corsAllowedOrigins.length > 0) {
    cors = new cloudflare.R2BucketCors(`${args.name}-cors`, {
      accountId: args.accountId,
      bucketName: bucket.name,
      rules: [
        {
          allowed: {
            origins: args.corsAllowedOrigins,
            methods: ['GET', 'PUT', 'POST', 'DELETE', 'HEAD'],
            headers: ['*'],
          },
          maxAgeSeconds: 3600,
        },
      ],
    });
  }

  let lifecycle: cloudflare.R2BucketLifecycle | undefined;
  const expiryDays = args.tempPrefixExpiryDays ?? 7;
  if (expiryDays > 0) {
    lifecycle = new cloudflare.R2BucketLifecycle(`${args.name}-lifecycle`, {
      accountId: args.accountId,
      bucketName: bucket.name,
      rules: [
        {
          id: 'expire-temp',
          enabled: true,
          conditions: { prefix: 'temp/' },
          deleteObjectsTransition: {
            condition: { type: 'Age', maxAge: expiryDays * 24 * 60 * 60 },
          },
        },
      ],
    });
  }

  return { bucket, cors, lifecycle };
}
