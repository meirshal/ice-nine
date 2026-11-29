/**
 * `sdlc deploy --app <app> --env <slug>` — deploy ONE app the same way the
 * preview pipeline does, so CI env deploys (deploy.yml) and previews share a
 * single code path. Handles the per-app quirks that a bare
 * `wrangler deploy --env <slug>` gets wrong:
 *
 *   - web-app-1: Vite plugin resolves the env at BUILD time (CLOUDFLARE_ENV)
 *     and emits a deploy-config redirect — `--env` on deploy is IGNORED.
 *   - agent-1: flue build emits a single-env bundle in dist/ and drops
 *     `.wrangler/deploy` redirects that must be cleared before deploying.
 *   - agent-1 secrets: provisioned from env vars after deploy (empty skipped).
 *
 * Assumes the env.<slug> wrangler block already exists (run
 * `sdlc generate-wrangler-env` first — CI does).
 */
import { Command } from 'commander';
import { logger } from '../lib/logger.js';
import { wranglerDeploy, putWorkerSecrets } from '../lib/wrangler.js';
import { APPS, type AppName } from '../types.js';

export function registerDeployCommand(program: Command): void {
  program
    .command('deploy')
    .description('Deploy one app to an environment (same path previews use)')
    .requiredOption('--app <name>', `one of: ${APPS.join(', ')}`)
    .requiredOption('--env <slug>', 'environment slug (dev, staging, prod, or a preview slug)')
    .action(async (opts: { app: string; env: string }) => {
      if (!APPS.includes(opts.app as AppName)) {
        throw new Error(`Unknown app "${opts.app}". Expected one of: ${APPS.join(', ')}`);
      }
      const app = opts.app as AppName;
      logger.info('Deploying', { app, env: opts.env });
      await wranglerDeploy({ app, envSlug: opts.env });
      await putWorkerSecrets(app, `ice-nine-${app}-${opts.env}`, `apps/${app}`);
      logger.success('Deployed', { app, env: opts.env });
    });
}
