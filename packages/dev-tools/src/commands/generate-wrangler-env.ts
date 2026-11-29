/**
 * `sdlc generate-wrangler-env` — fill the per-PR `env.<slug>` block in a
 * given app's wrangler.jsonc from a Pulumi outputs JSON file.
 *
 * Each app's wrangler.jsonc has a comment block of the form:
 *
 *   // __preview_template:start
 *   // {
 *   //   "name": "ice-nine-api-{{SLUG}}",
 *   //   "vars": { "HYPERDRIVE_ID": "{{HYPERDRIVE_ID}}", ... },
 *   //   "r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "{{R2_BUCKET}}" }]
 *   // }
 *   // __preview_template:end
 *
 * This command strips the `// ` prefix, parses the JSON, substitutes
 * `{{PLACEHOLDER}}` tokens from the Pulumi outputs file, and writes the
 * result back into the on-disk wrangler.jsonc as a real `env.<slug>` block,
 * preserving all surrounding comments.
 *
 * Supported placeholders (mapped from PulumiOutputs). This is an explicit
 * ALLOWLIST — the exact set of `{{PLACEHOLDER}}` tokens the `__preview_template`
 * blocks across the `apps/<name>/wrangler.jsonc` files actually reference:
 *   - {{SLUG}}, {{PR_NUMBER}}, {{ROUTE_DOMAIN}}, {{TEAM_DOMAIN}}, {{API_AUD}}
 *   - {{HYPERDRIVE_ID}}
 *   - {{R2_BUCKET}} (= r2BucketName ?? r2UploadsBucketName)
 *   - {{KV_NAMESPACE_ID}} (= kvNamespaceId ?? kvId)
 *   - {{QUEUE_NAME}}
 *   - {{DLQ_NAME}}
 *   - {{INFR_ENV}}, {{FRONT_DOOR_HOSTNAME}}
 *   - {{AGENT_ONE_R2_BUCKET_NAME}}, {{AGENT_ONE_KV_ID}}
 *
 * SECURITY: there is deliberately NO catch-all that exposes arbitrary Pulumi
 * outputs as `{{UPPER_SNAKE}}`. Pulumi outputs are frequently read with
 * `--show-secrets` (see migrations.yml), so a catch-all would silently hand a
 * secret value (e.g. a `DATABASE_URL` connection string) to a wrangler `vars`
 * substitution — baking a plaintext credential into deploy config. Each value
 * is additionally shape-validated (`validatePlaceholderValue`) against a
 * per-kind regex; a value that fails its shape check (e.g. a
 * `postgres://user:pass@host/db` connection string can't match `BUCKET_RE`) is
 * refused and skipped with a warning.
 */
import { Command } from 'commander';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { logger } from '../lib/logger.js';
import {
  extractPreviewTemplate,
  setEnvBlock,
  substitutePlaceholders,
} from '../lib/jsonc.js';
import { loadPulumiOutputsFromFile } from '../lib/pulumi.js';
import type { PulumiOutputs } from '../types.js';

/**
 * Value-shape validators keyed by the kind of a placeholder. A placeholder is
 * only emitted into the substitution map when its resolved value passes the
 * validator for its kind. This is the second line of defence (after the
 * allowlist): even an allowlisted key must not carry a tampered / secret-looking
 * value into a plaintext wrangler `vars` block.
 */
type ValueKind = 'slug' | 'prNumber' | 'id' | 'aud' | 'hostname' | 'bucket' | 'infrEnv';

/** DNS-label-ish: lowercase alphanumerics + hyphens, bounded length. */
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const PR_NUMBER_RE = /^\d{1,10}$/;
/** Cloudflare resource IDs are 32-char hex; KV/queue/HD names are `[a-z0-9-]`. */
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
/** CF Access AUD tags are 64-char hex. */
const AUD_RE = /^[a-f0-9]{32,128}$/;
/** Hostname: dotted DNS labels, no scheme, no path, no credentials. */
const HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
/** R2 bucket names: lowercase alphanumerics + hyphens. */
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
/** `dev` | `staging` | `prod` | `preview-...`. */
const INFR_ENV_RE = /^(dev|staging|prod|preview-[a-z0-9-]{1,63})$/;

const VALIDATORS: Record<ValueKind, RegExp> = {
  slug: SLUG_RE,
  prNumber: PR_NUMBER_RE,
  id: ID_RE,
  aud: AUD_RE,
  hostname: HOSTNAME_RE,
  bucket: BUCKET_RE,
  infrEnv: INFR_ENV_RE,
};

/**
 * Validate a resolved placeholder value against its expected shape. Returns the
 * value when acceptable, or `null` (with a warning logged) when it must be
 * skipped. The per-kind shape validators structurally reject secret/URL-shaped
 * values (a `postgres://user:pass@host/db` connection string can't match
 * `BUCKET_RE`, `ID_RE`, etc.). Exposed for unit tests.
 */
export function validatePlaceholderValue(
  key: string,
  value: string,
  kind: ValueKind,
): string | null {
  if (!VALIDATORS[kind].test(value)) {
    logger.warn('Skipping substitution value that failed shape validation', {
      placeholder: key,
      kind,
    });
    return null;
  }
  return value;
}

/**
 * Build the `{{KEY}}: value` substitution map from Pulumi outputs + the slug.
 *
 * The map is built from an explicit ALLOWLIST of the placeholders the
 * `__preview_template` blocks reference — there is NO catch-all exposing
 * arbitrary Pulumi outputs (which may be secrets when produced with
 * `--show-secrets`). Every value is additionally shape-validated before it is
 * admitted; a value that fails its per-kind shape check (which structurally
 * excludes secret/URL-shaped values) is skipped with a warning rather than
 * substituted.
 *
 * Exposed for unit tests.
 */
export function buildSubstitutions(
  outputs: PulumiOutputs,
  slug: string,
): Record<string, string> {
  const subs: Record<string, string> = {};

  const put = (key: string, raw: unknown, kind: ValueKind): void => {
    if (raw === undefined || raw === null) return;
    const validated = validatePlaceholderValue(key, String(raw), kind);
    if (validated !== null) subs[key] = validated;
  };

  put('SLUG', outputs.slug ?? slug, 'slug');
  // PR number: prefer the stack output (works for branch-sanitized slugs);
  // fall back to parsing a `preview-pr-<N>` slug.
  const prOut = outputs.prNumberOut ?? outputs.prNumber;
  if (prOut !== undefined) put('PR_NUMBER', prOut, 'prNumber');
  const prMatch = /^preview-pr-(\d+)$/.exec(slug);
  if (subs.PR_NUMBER === undefined && prMatch) put('PR_NUMBER', prMatch[1]!, 'prNumber');

  put('HYPERDRIVE_ID', outputs.hyperdriveId, 'id');
  put('R2_BUCKET', outputs.r2BucketName ?? outputs.r2UploadsBucketName, 'bucket');
  put('KV_NAMESPACE_ID', outputs.kvNamespaceId ?? outputs.kvId, 'id');
  put('QUEUE_NAME', outputs.queueName, 'id');
  put('DLQ_NAME', outputs.dlqName, 'id');
  put('ROUTE_DOMAIN', outputs.routeDomain, 'hostname');
  put('TEAM_DOMAIN', outputs.teamDomain, 'hostname');
  put('API_AUD', outputs.apiAud, 'aud');
  put('INFR_ENV', outputs.infrEnv, 'infrEnv');
  put('FRONT_DOOR_HOSTNAME', outputs.frontDoorHostname, 'hostname');
  put('AGENT_ONE_R2_BUCKET_NAME', outputs.agentOneR2BucketName, 'bucket');
  put('AGENT_ONE_KV_ID', outputs.agentOneKvId, 'id');

  return subs;
}

export interface GenerateOpts {
  app: string;
  slug: string;
  /** Path to a `pulumi stack output --json` dump. Ignored when `outputs` is set. */
  pulumiOutputs?: string;
  /** Already-loaded Pulumi outputs (e.g. from `pulumiOutputs(stack)`). */
  outputs?: PulumiOutputs;
  /** Absolute or relative path to repo root; defaults to process.cwd(). */
  repoRoot?: string;
}

/**
 * Core implementation, separated from the CLI so tests can drive it directly
 * without spawning a child process.
 */
export async function generateWranglerEnv(opts: GenerateOpts): Promise<{
  written: boolean;
  outputFile: string;
}> {
  const root = opts.repoRoot ?? process.cwd();
  const wranglerPath = resolve(root, 'apps', opts.app, 'wrangler.jsonc');
  if (!opts.outputs && !opts.pulumiOutputs) {
    throw new Error('generateWranglerEnv: provide either `outputs` or `pulumiOutputs`.');
  }
  const outputs =
    opts.outputs ?? (await loadPulumiOutputsFromFile(resolve(root, opts.pulumiOutputs!)));

  const source = await readFile(wranglerPath, 'utf-8');
  const extracted = extractPreviewTemplate(source);
  if (!extracted) {
    throw new Error(
      `No __preview_template block found in ${wranglerPath}. Expected '// __preview_template:start' and '// __preview_template:end' markers.`,
    );
  }

  const subs = buildSubstitutions(outputs, opts.slug);
  const rendered = substitutePlaceholders(extracted.template, subs);
  const next = setEnvBlock(source, opts.slug, rendered);

  await writeFile(wranglerPath, next, 'utf-8');
  return { written: true, outputFile: wranglerPath };
}

export function registerGenerateWranglerEnvCommand(program: Command): void {
  program
    .command('generate-wrangler-env')
    .description('Render the preview-template block in apps/<app>/wrangler.jsonc')
    .requiredOption('--app <name>', 'app directory name under apps/')
    .requiredOption('--slug <slug>', 'env slug (e.g. preview-pr-42)')
    .requiredOption('--pulumi-outputs <path>', 'path to Pulumi outputs JSON file')
    .action(async (opts: { app: string; slug: string; pulumiOutputs: string }) => {
      const result = await generateWranglerEnv({
        app: opts.app,
        slug: opts.slug,
        pulumiOutputs: opts.pulumiOutputs,
      });
      logger.success('Wrote env block', { file: result.outputFile, slug: opts.slug });
    });
}
