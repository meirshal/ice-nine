/**
 * Unit tests for `generate-wrangler-env`.
 *
 * Covers:
 *   - Template found → placeholders substituted, env block inserted.
 *   - Template missing → readable error.
 *   - buildSubstitutions surface matches the supported placeholder set.
 */
import { describe, it, expect } from 'vitest';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import {
  generateWranglerEnv,
  buildSubstitutions,
  validatePlaceholderValue,
} from '../src/commands/generate-wrangler-env.js';

const SAMPLE_WRANGLER = `// wrangler.jsonc for api-app-1
{
  "name": "ice-nine-api",
  "main": "src/index.ts",
  "compatibility_date": "2025-01-01",
  "env": {
    "dev": { "name": "ice-nine-api-dev" }
  }
  // __preview_template:start
  // {
  //   "name": "ice-nine-api-{{SLUG}}",
  //   "vars": {
  //     "INFR_ENV": "preview-{{PR_NUMBER}}",
  //     "ROUTE_DOMAIN": "{{ROUTE_DOMAIN}}"
  //   },
  //   "hyperdrive": [{ "binding": "HYPERDRIVE", "id": "{{HYPERDRIVE_ID}}" }],
  //   "r2_buckets": [{ "binding": "UPLOADS", "bucket_name": "{{R2_BUCKET}}" }]
  // }
  // __preview_template:end
}
`;

async function setupRepo(): Promise<{ root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'sdlc-test-'));
  await mkdir(join(root, 'apps', 'api-app-1'), { recursive: true });
  await writeFile(join(root, 'apps', 'api-app-1', 'wrangler.jsonc'), SAMPLE_WRANGLER, 'utf-8');
  return {
    root,
    cleanup: async () => {
      await rm(root, { recursive: true, force: true });
    },
  };
}

describe('buildSubstitutions', () => {
  it('exposes the documented placeholder set', () => {
    const subs = buildSubstitutions(
      {
        hyperdriveId: 'hd-abc',
        r2BucketName: 'ice-nine-uploads-pr-42',
        kvNamespaceId: 'kv-xyz',
        queueName: 'work-pr-42',
        routeDomain: 'preview-pr-42.example.com',
        teamDomain: 'ice-nine.cloudflareaccess.com',
        // CF Access AUD tags are 32–128 hex chars (see AUD_RE); use a valid one.
        apiAud: 'a'.repeat(64),
      },
      'preview-pr-42',
    );
    expect(subs.SLUG).toBe('preview-pr-42');
    expect(subs.PR_NUMBER).toBe('42');
    expect(subs.HYPERDRIVE_ID).toBe('hd-abc');
    expect(subs.R2_BUCKET).toBe('ice-nine-uploads-pr-42');
    expect(subs.KV_NAMESPACE_ID).toBe('kv-xyz');
    expect(subs.QUEUE_NAME).toBe('work-pr-42');
    expect(subs.ROUTE_DOMAIN).toBe('preview-pr-42.example.com');
    expect(subs.TEAM_DOMAIN).toBe('ice-nine.cloudflareaccess.com');
    expect(subs.API_AUD).toBe('a'.repeat(64));
  });

  it('falls back from kvNamespaceId to kvId', () => {
    const subs = buildSubstitutions({ kvId: 'fallback' }, 'preview-pr-7');
    expect(subs.KV_NAMESPACE_ID).toBe('fallback');
  });

  it('resolves the agent-1 / front-door allowlisted placeholders', () => {
    const subs = buildSubstitutions(
      {
        infrEnv: 'preview-pr-42',
        frontDoorHostname: 'preview-pr-42.example.com',
        agentOneR2BucketName: 'ice-nine-agent-1-pr-42',
        agentOneKvId: 'abc123def456',
      },
      'preview-pr-42',
    );
    expect(subs.INFR_ENV).toBe('preview-pr-42');
    expect(subs.FRONT_DOOR_HOSTNAME).toBe('preview-pr-42.example.com');
    expect(subs.AGENT_ONE_R2_BUCKET_NAME).toBe('ice-nine-agent-1-pr-42');
    expect(subs.AGENT_ONE_KV_ID).toBe('abc123def456');
  });

  it('does NOT expose arbitrary Pulumi outputs via a catch-all', () => {
    const subs = buildSubstitutions(
      {
        hyperdriveId: 'hd-abc',
        // Extra outputs that are NOT in the allowlist — a catch-all would have
        // exposed these as {{NEON_POOLED_URL}} / {{SOME_INTERNAL_TOKEN}}.
        neonPooledUrl: 'postgres://user:secretpass@ep-1.neon.tech/db',
        someInternalToken: 'tok_' + 'A1b2C3d4'.repeat(6),
      } as Record<string, unknown>,
      'preview-pr-42',
    );
    expect(subs.HYPERDRIVE_ID).toBe('hd-abc');
    expect(subs.NEON_POOLED_URL).toBeUndefined();
    expect(subs.SOME_INTERNAL_TOKEN).toBeUndefined();
    // No placeholder anywhere in the map may carry a credentialed URL.
    for (const v of Object.values(subs)) {
      expect(v).not.toMatch(/:\/\//);
    }
  });

  it('rejects a secret-shaped value on an allowlisted key via the shape validator', () => {
    // A tampered/misconfigured output where DATABASE_URL-ish content is placed
    // on an allowlisted key must be refused by the per-kind shape validator
    // (a connection string can't match BUCKET_RE / HOSTNAME_RE), not substituted.
    const subs = buildSubstitutions(
      {
        r2BucketName: 'postgres://user:pass@host:5432/db',
        teamDomain: 'https://team.cloudflareaccess.com',
      } as Record<string, unknown>,
      'preview-pr-42',
    );
    expect(subs.R2_BUCKET).toBeUndefined();
    expect(subs.TEAM_DOMAIN).toBeUndefined();
  });

  it('substitutes a realistic long agent-1 bucket name (regression: looksLikeSecret false-positive)', () => {
    // Regression for the removed `looksLikeSecret` heuristic, which flagged this
    // ~49-char lowercase+digit+hyphen bucket name as "secret" (length >= 40 &&
    // >= 3 char classes) and skipped it, breaking EVERY preview deploy with
    // `Missing substitution for placeholder {{AGENT_ONE_R2_BUCKET_NAME}}`.
    const bucket = 'ice-nine-preview-bootstrap-branch-p-agent-1';
    const subs = buildSubstitutions(
      { agentOneR2BucketName: bucket } as Record<string, unknown>,
      'preview-bootstrap-branch-p',
    );
    expect(subs.AGENT_ONE_R2_BUCKET_NAME).toBe(bucket);
    // The shape validator still guards: a genuine secret on a bucket-kind key
    // is rejected, proving security intent is preserved without the heuristic.
    expect(validatePlaceholderValue('AGENT_ONE_R2_BUCKET_NAME', bucket, 'bucket')).toBe(bucket);
    expect(
      validatePlaceholderValue('AGENT_ONE_R2_BUCKET_NAME', 'postgres://u:p@h/db', 'bucket'),
    ).toBeNull();
  });

  it('rejects a DATABASE_URL key outright (not in the allowlist)', () => {
    const subs = buildSubstitutions(
      {
        DATABASE_URL: 'postgres://user:pass@host/db',
        databaseUrl: 'postgres://user:pass@host/db',
      } as Record<string, unknown>,
      'preview-pr-42',
    );
    expect(subs.DATABASE_URL).toBeUndefined();
  });
});

describe('validatePlaceholderValue', () => {
  it('accepts well-shaped values', () => {
    expect(validatePlaceholderValue('SLUG', 'preview-pr-42', 'slug')).toBe('preview-pr-42');
    expect(validatePlaceholderValue('API_AUD', 'a'.repeat(64), 'aud')).toBe('a'.repeat(64));
    expect(
      validatePlaceholderValue('FRONT_DOOR_HOSTNAME', 'pr-42.example.com', 'hostname'),
    ).toBe('pr-42.example.com');
  });

  it('refuses connection strings / credentialed URLs regardless of kind', () => {
    expect(
      validatePlaceholderValue('R2_BUCKET', 'postgres://u:p@host/db', 'bucket'),
    ).toBeNull();
    expect(
      validatePlaceholderValue('TEAM_DOMAIN', 'https://host/path', 'hostname'),
    ).toBeNull();
  });

  it('refuses values that fail their shape validator', () => {
    expect(validatePlaceholderValue('SLUG', 'Not A Slug!', 'slug')).toBeNull();
    expect(validatePlaceholderValue('API_AUD', 'not-hex', 'aud')).toBeNull();
  });
});

describe('generateWranglerEnv', () => {
  it('substitutes placeholders and writes the env.<slug> block', async () => {
    const { root, cleanup } = await setupRepo();
    try {
      const outputsPath = join(root, 'outputs.json');
      await writeFile(
        outputsPath,
        JSON.stringify({
          hyperdriveId: 'hd-test-001',
          r2BucketName: 'uploads-test',
          routeDomain: 'preview-pr-42.example.com',
        }),
        'utf-8',
      );

      const result = await generateWranglerEnv({
        app: 'api-app-1',
        slug: 'preview-pr-42',
        pulumiOutputs: 'outputs.json',
        repoRoot: root,
      });
      expect(result.written).toBe(true);

      const updated = await readFile(
        join(root, 'apps', 'api-app-1', 'wrangler.jsonc'),
        'utf-8',
      );
      const parsed = parseJsonc(updated) as {
        env: Record<string, {
          name: string;
          vars: Record<string, string>;
          hyperdrive: { id: string }[];
          r2_buckets: { bucket_name: string }[];
        }>;
      };
      const envBlock = parsed.env['preview-pr-42']!;
      expect(envBlock.name).toBe('ice-nine-api-preview-pr-42');
      expect(envBlock.vars.INFR_ENV).toBe('preview-42');
      expect(envBlock.vars.ROUTE_DOMAIN).toBe('preview-pr-42.example.com');
      expect(envBlock.hyperdrive[0]!.id).toBe('hd-test-001');
      expect(envBlock.r2_buckets[0]!.bucket_name).toBe('uploads-test');

      // The original dev env must still be present.
      expect(parsed.env.dev).toBeDefined();
      // Comments / structure preserved.
      expect(updated).toContain('// wrangler.jsonc for api-app-1');
      expect(updated).toContain('__preview_template:start');
    } finally {
      await cleanup();
    }
  });

  it('accepts already-loaded outputs (in-memory, no file) — the preview create path', async () => {
    const { root, cleanup } = await setupRepo();
    try {
      const result = await generateWranglerEnv({
        app: 'api-app-1',
        slug: 'preview-pr-9',
        outputs: {
          hyperdriveId: 'hd-mem-009',
          r2BucketName: 'uploads-mem',
          routeDomain: 'preview-pr-9.example.com',
        },
        repoRoot: root,
      });
      expect(result.written).toBe(true);
      const updated = await readFile(
        join(root, 'apps', 'api-app-1', 'wrangler.jsonc'),
        'utf-8',
      );
      expect(updated).toContain('hd-mem-009');
      expect(updated).toContain('ice-nine-api-preview-pr-9');
    } finally {
      await cleanup();
    }
  });

  it('throws when neither outputs nor a pulumiOutputs path is provided', async () => {
    const { root, cleanup } = await setupRepo();
    try {
      await expect(
        generateWranglerEnv({ app: 'api-app-1', slug: 'preview-pr-8', repoRoot: root }),
      ).rejects.toThrow(/provide either/);
    } finally {
      await cleanup();
    }
  });

  it('throws a readable error when the template block is missing', async () => {
    const { root, cleanup } = await setupRepo();
    try {
      // Overwrite with no template markers.
      await writeFile(
        join(root, 'apps', 'api-app-1', 'wrangler.jsonc'),
        '{"name":"ice-nine-api"}\n',
        'utf-8',
      );
      const outputsPath = join(root, 'outputs.json');
      await writeFile(outputsPath, '{}', 'utf-8');

      await expect(
        generateWranglerEnv({
          app: 'api-app-1',
          slug: 'preview-pr-7',
          pulumiOutputs: 'outputs.json',
          repoRoot: root,
        }),
      ).rejects.toThrow(/__preview_template/);
    } finally {
      await cleanup();
    }
  });
});
