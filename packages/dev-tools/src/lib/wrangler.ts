/**
 * Thin wrapper around the `wrangler` CLI via execa.
 *
 * We shell out (rather than importing the JS API) because:
 *   - Wrangler's programmatic API is unstable.
 *   - Workers builds are infrequent operations where process-spawn overhead
 *     is irrelevant.
 *   - It keeps the CLI honest about the same arguments a human would type.
 */
import { execa } from 'execa';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { type AppName } from '../types.js';

/**
 * agent-1 is Flue-built: the deployable bundle comes from
 * `flue build --target cloudflare`, and env selection happens at BUILD time
 * via CLOUDFLARE_ENV (the emitted wrangler.json is single-env-resolved, so
 * `wrangler deploy --env <slug>` doesn't work against it). Mirrors the
 * deploy-agent-1 job in .github/workflows/deploy.yml.
 */
const FLUE_APPS: ReadonlySet<string> = new Set(['agent-1']);

/**
 * Apps whose wrangler config points at build OUTPUT (e.g. web-app-1's
 * `assets.directory: ./build/client` from `react-router build`). Their
 * package `build` script must run before `wrangler deploy`.
 */
const PREBUILD_APPS: ReadonlySet<string> = new Set(['web-app-1']);

/**
 * Per-app Worker secrets to provision after deploy, read from the process
 * env (CI passes them via the workflow's `secrets:`). Secrets are per-worker
 * on Cloudflare, so a freshly-created preview worker has NONE — without this
 * the agent fails its first model call with a generic internal error.
 * Empty/unset values are SKIPPED (an empty `wrangler secret put` uploads an
 * empty string, which is worse than no secret at all).
 */
const APP_SECRETS: Readonly<Record<string, readonly string[]>> = {
  'api-app-1': ['CORALOGIX_SEND_DATA_KEY'],
  'web-app-1': ['CORALOGIX_SEND_DATA_KEY'],
  'worker-app-1': ['CORALOGIX_SEND_DATA_KEY', 'INTERNAL_TRIGGER_TOKEN'],
  scheduler: ['CORALOGIX_SEND_DATA_KEY'],
  'agent-1': ['ANTHROPIC_API_KEY', 'BRAVE_SEARCH_API_KEY', 'CORALOGIX_SEND_DATA_KEY', 'INTERNAL_TRIGGER_TOKEN'],
};

export async function putWorkerSecrets(app: AppName, workerName: string, cwd: string): Promise<void> {
  for (const name of APP_SECRETS[app] ?? []) {
    const value = process.env[name];
    if (!value) continue;
    await execa('npx', ['wrangler', 'secret', 'put', name, '--name', workerName], {
      cwd,
      input: value, // stdin — never on argv
      stdout: process.stderr,
      stderr: process.stderr,
    });
  }
}

export interface WranglerDeployOpts {
  app: AppName;
  envSlug: string;
  cwd?: string;
}

export async function wranglerDeploy(opts: WranglerDeployOpts): Promise<void> {
  const appDir = `apps/${opts.app}`;
  if (FLUE_APPS.has(opts.app)) {
    await execa('npx', ['flue', 'build', '--target', 'cloudflare'], {
      cwd: opts.cwd ?? appDir,
      stdio: ['ignore', process.stderr, process.stderr],
      env: { ...process.env, CLOUDFLARE_ENV: opts.envSlug },
    });
    // flue build drops `.wrangler/deploy/config.json` redirects in the app
    // root + src/; wrangler refuses to deploy the dist bundle while a redirect
    // with a different base path exists. Clear them first.
    const base = opts.cwd ?? appDir;
    await rm(join(base, '.wrangler', 'deploy'), { recursive: true, force: true });
    await rm(join(base, 'src', '.wrangler', 'deploy'), { recursive: true, force: true });
    await execa(
      'npx',
      ['wrangler', 'deploy', '--cwd', `dist/ice_nine_${opts.app.replace(/-/g, '_')}`],
      { cwd: base, stdio: ['ignore', process.stderr, process.stderr] },
    );
    return;
  }
  if (PREBUILD_APPS.has(opts.app)) {
    // The Cloudflare Vite plugin resolves the target environment at BUILD time
    // (CLOUDFLARE_ENV) and emits a single-env wrangler.json + a
    // `.wrangler/deploy/config.json` redirect that `wrangler deploy` follows —
    // a `--env` flag on deploy is IGNORED for these apps (it would silently
    // deploy the top-level env). So: build with CLOUDFLARE_ENV, deploy bare.
    await execa('pnpm', ['run', 'build'], {
      cwd: opts.cwd ?? appDir,
      stdio: ['ignore', process.stderr, process.stderr],
      env: { ...process.env, CLOUDFLARE_ENV: opts.envSlug },
    });
    await execa('npx', ['wrangler', 'deploy'], {
      cwd: opts.cwd ?? appDir,
      stdio: ['ignore', process.stderr, process.stderr],
    });
    return;
  }
  await execa(
    'npx',
    ['wrangler', 'deploy', '--env', opts.envSlug],
    { cwd: opts.cwd ?? appDir, stdio: ['ignore', process.stderr, process.stderr] },
  );
}

export interface WranglerDeleteOpts {
  app: AppName;
  envSlug: string;
  cwd?: string;
}

export async function wranglerDelete(opts: WranglerDeleteOpts): Promise<void> {
  const appDir = `apps/${opts.app}`;
  // Always delete by NAME, never by --env: `--env <slug>` requires the
  // generated env.<slug> block, which does not exist in a fresh CI checkout
  // (generate-wrangler-env only runs on the create path). With reject:false
  // that failure was SILENT — cleanup reported success while the preview
  // workers stayed deployed (and, with the per-PR Access app destroyed by
  // pulumi, publicly reachable WITHOUT auth). Worker names are deterministic:
  // ice-nine-<app>-<slug>.
  const name = `ice-nine-${opts.app}-${opts.envSlug}`;
  const res = await execa('npx', ['wrangler', 'delete', '--name', name, '--force'], {
    cwd: opts.cwd ?? appDir,
    stdio: ['ignore', process.stderr, process.stderr],
    reject: false,
  });
  if (res.exitCode !== 0) {
    // Missing worker is fine (idempotent teardown); anything else must FAIL
    // the job loudly rather than leave an unauthenticated worker running.
    const probe = await execa('npx', ['wrangler', 'deployments', 'list', '--name', name], {
      cwd: opts.cwd ?? appDir,
      reject: false,
    });
    if (probe.exitCode === 0) {
      throw new Error(`wrangler delete failed but worker ${name} still exists`);
    }
  }
}

/**
 * Deploy order matters: Cloudflare rejects a deploy whose service binding
 * references a Worker that doesn't exist yet [code 10143]. Dependencies
 * first — api-app-1 and agent-1 bind nothing; worker-app-1 binds AGENT_1;
 * web-app-1 binds API + AGENT_1.
 */
const DEPLOY_ORDER: readonly AppName[] = [
  'api-app-1',
  'agent-1',
  'worker-app-1',
  'scheduler',
  'web-app-1',
];

export async function deployAllApps(envSlug: string): Promise<void> {
  for (const app of DEPLOY_ORDER) {
    await wranglerDeploy({ app, envSlug });
    await putWorkerSecrets(app, `ice-nine-${app}-${envSlug}`, `apps/${app}`);
  }
}

export async function deleteAllApps(envSlug: string): Promise<void> {
  // Cloudflare refuses to delete a Worker that is a Queue consumer [10064],
  // so detach worker-app-1 from the per-slug queue first. reject:false is fine
  // HERE (queue or consumer may already be gone) — the wranglerDelete probe
  // below still catches a worker that survives deletion.
  await execa(
    'npx',
    ['wrangler', 'queues', 'consumer', 'remove', `ice-nine-main-${envSlug}`, `ice-nine-worker-app-1-${envSlug}`],
    { cwd: 'apps/worker-app-1', stdio: ['ignore', process.stderr, process.stderr], reject: false },
  );
  // Reverse order so dependents are removed before their dependencies.
  for (const app of [...DEPLOY_ORDER].reverse()) {
    await wranglerDelete({ app, envSlug });
  }
}
