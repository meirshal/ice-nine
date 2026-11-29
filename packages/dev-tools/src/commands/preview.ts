/**
 * `sdlc preview ...` subcommands.
 *
 * Modes:
 *   - `sdlc preview <branch>` (positional, no subcommand) — print the slug
 *     for a branch name and exit. Used by CI's slug step.
 *   - `sdlc preview create --pr <N> [--parent <ref>]` — create Neon branch,
 *     Pulumi-up preview stack, deploy all 5 Workers, print URL.
 *   - `sdlc preview delete --pr <N>` — reverse.
 *   - `sdlc preview url --pr <N>` — print preview URL.
 *   - `sdlc preview refresh --pr <N>` — re-deploy without recreating state.
 */
import { existsSync } from 'node:fs';
import { Command } from 'commander';
import { execa } from 'execa';
import { logger } from '../lib/logger.js';
import { pulumiUp, pulumiDestroy, pulumiOutputs } from '../lib/pulumi.js';
import { deployAllApps, deleteAllApps } from '../lib/wrangler.js';
import { generateWranglerEnv } from './generate-wrangler-env.js';
import { APPS } from '../types.js';
import { createBranch, deleteBranch, findBranchByName } from '../lib/neon-api.js';
import { emptyR2Bucket } from '../lib/r2.js';

/**
 * Apply Prisma migrations to the preview branch's fresh Neon database.
 *
 * Must run AFTER `pulumi up` (the branch + its connection strings only exist
 * once the stack has applied) and BEFORE Workers are deployed — otherwise a
 * schema-changing PR deploys Workers against a stale/empty schema.
 *
 * `DATABASE_URL`/`DIRECT_URL` are passed only in the child process env (never
 * logged, never touch argv) — mirrors `.github/workflows/migrations.yml`'s
 * `migrate-up` job, which sets the same two vars from the equivalent
 * `neonPooledUrl`/`neonDirectUrl` outputs on the environment stack.
 *
 * The connection strings are SECRET stack outputs, so the bulk
 * `pulumiOutputs()` JSON (no `--show-secrets`) returns them as the literal
 * string "[secret]" — they must be fetched individually with
 * `--show-secrets`, captured into memory only.
 */
async function secretStackOutput(
  stack: string,
  name: string,
  workDir = 'infra/src/preview',
): Promise<string | undefined> {
  try {
    const { stdout } = await execa(
      'pulumi',
      ['stack', 'output', name, '--show-secrets', '--stack', stack],
      { cwd: workDir },
    );
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export async function runPreviewMigrations(stack: string): Promise<void> {
  const databaseUrl = await secretStackOutput(stack, 'databaseUrl');
  const directUrl = await secretStackOutput(stack, 'directUrl');
  if (!databaseUrl) {
    throw new Error('Pulumi output "databaseUrl" is missing — cannot apply preview migrations');
  }
  logger.info('applying migrations to preview branch');
  await execa('pnpm', ['--filter', '@ice-nine/database', 'migrate:deploy'], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      ...(directUrl ? { DIRECT_URL: directUrl } : {}),
    },
    stdio: ['ignore', process.stderr, process.stderr],
  });
  logger.success('Preview migrations applied');
}

/**
 * Seed golden eval datasets into the preview branch. Runs after
 * migrations so the tables exist. Non-fatal by design: a preview without
 * golden data still works for everything except eval runs, and forks that
 * delete `eval-fixtures/` shouldn't have broken previews. The connection
 * string stays in the child env, never on argv or in logs. This is also
 * the substrate a PR eval gate relies on.
 */
export async function seedPreviewEvalFixtures(
  stack: string,
  fixturesDir = 'apps/agent-1/eval-fixtures',
): Promise<void> {
  if (!existsSync(fixturesDir)) {
    logger.info('no eval fixtures directory, skipping golden seed', { fixturesDir });
    return;
  }
  const databaseUrl = await secretStackOutput(stack, 'directUrl');
  if (!databaseUrl) {
    logger.warn('directUrl output missing, skipping golden seed');
    return;
  }
  logger.info('seeding golden eval fixtures into preview branch');
  try {
    await execa('node', ['packages/dev-tools/bin/sdlc.js', 'evals', 'seed', '--fixtures', fixturesDir], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ['ignore', process.stderr, process.stderr],
    });
    logger.success('Golden eval fixtures seeded');
  } catch (err) {
    logger.warn('golden seed failed (non-fatal)', {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Sanitize a git branch name into a DNS-safe, Pulumi-safe slug (<=22 chars).
 * Mirrors the algorithm from `project-template`'s sdlc preview command.
 */
export function createPreviewName(branchName: string): string {
  let name = branchName.replace(/^refs\/heads\//, '');
  name = name.replace(/^(feature\/|bug\/|bugfix\/|chore\/|fix\/|hotfix\/)/, '');
  name = name.replace(/[A-Z]+-\d+/g, '');
  name = name.replace(/_/g, '-');
  name = name.replace(/[^a-zA-Z0-9-]/g, '');
  name = name.replace(/--+/g, '-');
  name = name.replace(/^-|-$/g, '');
  name = name.substring(0, 22);
  name = name.replace(/-+$/, '');
  return name.toLowerCase();
}

export function previewSlugForPr(pr: number | string): string {
  return `preview-pr-${pr}`;
}

function previewStackName(slug: string): string {
  // Pulumi's self-managed (S3/R2) state backend requires the organization
  // segment to be literally `organization` — matches the global/environment
  // stacks (`organization/ice-nine-<stack>/<name>`). `org` is rejected with
  // "organization name must be 'organization'".
  return `organization/ice-nine-preview/${slug}`;
}

function previewUrl(slug: string, apex = 'example.com'): string {
  return `https://${slug}.${apex}`;
}

export function registerPreviewCommand(program: Command): void {
  const cmd = program.command('preview').description('Preview environment lifecycle');

  // Default action: `sdlc preview <branch>` — emit sanitized slug.
  cmd
    .argument('[branch]', 'branch name to sanitize into a slug')
    .action((branch?: string) => {
      if (!branch) {
        cmd.help();
        return;
      }
      // Sanitized slug only — consumed by CI as $GITHUB_OUTPUT.
      process.stdout.write(`${createPreviewName(branch)}\n`);
    });

  cmd
    .command('create')
    .description('Create a preview environment for a PR')
    .requiredOption('--pr <number>', 'pull request number')
    .option('--slug <slug>', 'preview slug (overrides the PR-derived slug; CI passes the branch-sanitized slug)')
    .option('--parent <ref>', 'parent ref for the Neon branch', 'main')
    .option('--neon-project <id>', 'override NEON_PROJECT_ID env var')
    .action(async (opts: { pr: string; slug?: string; parent: string; neonProject?: string }) => {
      const slug = opts.slug ?? previewSlugForPr(opts.pr);
      const projectId = opts.neonProject ?? process.env.NEON_PROJECT_ID;
      logger.info('Creating Neon branch', { slug, parent: opts.parent });
      if (projectId) {
        await createBranch({ projectId, name: `preview/${slug}`, parent: opts.parent });
      } else {
        logger.warn('NEON_PROJECT_ID not set — skipping Neon branch creation');
      }
      logger.info('Pulumi up preview stack', { stack: previewStackName(slug) });
      // Preview stacks are created dynamically, so (unlike dev/staging/prod,
      // whose config lives in committed Pulumi.<env>.yaml files) the program's
      // required config must be set here. Values come from CI env vars, with
      // the stack refs defaulting to the standard stack names.
      const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
      if (!accountId) throw new Error('CLOUDFLARE_ACCOUNT_ID env var is required');
      await pulumiUp({
        stack: previewStackName(slug),
        config: {
          'ice-nine-preview:accountId': accountId,
          'ice-nine-preview:globalStackRef':
            process.env.PULUMI_GLOBAL_STACK_REF ?? 'organization/ice-nine-global/global',
          'ice-nine-preview:envStackRef':
            process.env.PULUMI_ENV_STACK_REF ?? 'organization/ice-nine-environment/dev',
          'ice-nine-preview:prNumber': String(opts.pr),
        },
      });
      // Hydrate each app's env.<slug> block from the fresh stack outputs —
      // without this, `wrangler deploy --env <slug>` has no environment to
      // deploy (wrangler envs don't inherit; every binding must be restated).
      logger.info('Generating wrangler env blocks', { slug });
      const outputs = await pulumiOutputs(previewStackName(slug));
      for (const app of APPS) {
        await generateWranglerEnv({ app, slug, outputs });
      }
      // Apply schema migrations to the fresh preview branch BEFORE deploying
      // Workers — a schema-changing PR must not have its Workers come up
      // against a stale/empty schema. Fail loudly: Workers would be broken
      // anyway if this doesn't succeed.
      await runPreviewMigrations(previewStackName(slug));
      // Golden eval datasets: seed after migrations so eval-run has
      // cases to score in the preview — a PR eval gate depends on it.
      await seedPreviewEvalFixtures(previewStackName(slug));
      // Coralogix ingestion key is minted per-PR by the preview Pulumi stack
      // itself (it calls the same gated createCoralogixResources() factory as
      // the environment stack, requiring CORALOGIX_API_KEY in preview CI env)
      // — not inherited from the environment stack's outputs, and not a CI
      // secret. Feed it into putWorkerSecrets (reads process.env) the same
      // way the other agent-1 secrets already arrive via GH Actions env.
      const coralogixSendDataKey = outputs.coralogixSendDataKey as string | undefined;
      if (coralogixSendDataKey) {
        process.env.CORALOGIX_SEND_DATA_KEY = coralogixSendDataKey;
      }
      logger.info('Deploying Workers');
      await deployAllApps(slug);
      // The real hostname comes from the stack output (previewUrl(slug) would
      // fall back to a placeholder apex). stdout is consumed by CI via
      // `>> $GITHUB_OUTPUT`, so emit key=value lines only.
      const url = (outputs.previewUrl as string | undefined) ?? previewUrl(slug);
      logger.success('Preview ready', { url });
      process.stdout.write(`preview_url=${url}\n`);
      process.stdout.write(`api_url=${url}/api\n`);
    });

  cmd
    .command('delete')
    .description('Destroy a preview environment for a PR')
    .requiredOption('--pr <number>', 'pull request number')
    .option('--slug <slug>', 'preview slug (overrides the PR-derived slug; CI passes the branch-sanitized slug)')
    .option('--neon-project <id>', 'override NEON_PROJECT_ID env var')
    .action(async (opts: { pr: string; slug?: string; neonProject?: string }) => {
      const slug = opts.slug ?? previewSlugForPr(opts.pr);
      logger.info('Deleting Workers', { slug });
      await deleteAllApps(slug);
      // R2 refuses to delete non-empty buckets (409, code 10008), which fails
      // the whole `pulumi destroy` for any preview whose tests stored objects.
      // Empty the per-PR buckets first (missing bucket = no-op). Names mirror
      // infra/lib/naming.ts `previewName(slug, kind)`.
      await emptyR2Bucket(`ice-nine-preview-${slug}-uploads`);
      await emptyR2Bucket(`ice-nine-preview-${slug}-agent-1`);
      logger.info('Destroying Pulumi stack', { stack: previewStackName(slug) });
      await pulumiDestroy(previewStackName(slug));
      const projectId = opts.neonProject ?? process.env.NEON_PROJECT_ID;
      if (projectId) {
        const branch = await findBranchByName(projectId, `preview/${slug}`);
        if (branch) {
          logger.info('Deleting Neon branch', { branchId: branch.id });
          await deleteBranch(projectId, branch.id);
        }
      }
      logger.success('Preview deleted');
    });

  cmd
    .command('url')
    .description('Print the preview URL for a PR')
    .requiredOption('--pr <number>', 'pull request number')
    .option('--slug <slug>', 'preview slug (overrides the PR-derived slug)')
    .action((opts: { pr: string; slug?: string }) => {
      process.stdout.write(`${previewUrl(opts.slug ?? previewSlugForPr(opts.pr))}\n`);
    });

  cmd
    .command('refresh')
    .description('Re-deploy the preview Workers without touching Neon/Pulumi state')
    .requiredOption('--pr <number>', 'pull request number')
    .option('--slug <slug>', 'preview slug (overrides the PR-derived slug)')
    .action(async (opts: { pr: string; slug?: string }) => {
      const slug = opts.slug ?? previewSlugForPr(opts.pr);
      logger.info('Refreshing Workers', { slug });
      // Re-hydrate env blocks: CI checkouts are fresh, so the env.<slug>
      // blocks written by `preview create` don't exist in this working tree.
      const outputs = await pulumiOutputs(previewStackName(slug));
      for (const app of APPS) {
        await generateWranglerEnv({ app, slug, outputs });
      }
      // `refresh` also applies migrations, so a subsequent push with a new
      // migration on an already-created preview branch is picked up too.
      // `prisma migrate deploy` is idempotent — safe to re-run.
      await runPreviewMigrations(previewStackName(slug));
      await deployAllApps(slug);
      logger.success('Refresh complete');
    });

  cmd
    .command('outputs')
    .description('Print the Pulumi stack outputs for a preview PR')
    .requiredOption('--pr <number>', 'pull request number')
    .option('--slug <slug>', 'preview slug (overrides the PR-derived slug)')
    .action(async (opts: { pr: string; slug?: string }) => {
      const slug = opts.slug ?? previewSlugForPr(opts.pr);
      const outputs = await pulumiOutputs(previewStackName(slug));
      process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`);
    });
}
