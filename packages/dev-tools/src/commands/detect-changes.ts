/**
 * `sdlc detect-changes` — walk the monorepo, diff `git diff <base>...HEAD`,
 * map each changed path to an app/package, and emit a JSON list to stdout.
 *
 * Output:
 *   {
 *     "base": "main",
 *     "head": "HEAD",
 *     "changed": [
 *       { "package": "@ice-nine/api-app-1", "path": "apps/api-app-1", "kind": "app" },
 *       ...
 *     ]
 *   }
 *
 * Implementation: invoked `git diff --name-only <base>...HEAD` and bucket
 * each path by its `apps/<x>` or `packages/<x>` prefix.
 */
import { Command } from 'commander';
import { execa } from 'execa';
import { logger } from '../lib/logger.js';
import type { DetectChangesResult, DetectedChange } from '../types.js';

export interface DetectChangesOpts {
  base?: string;
  head?: string;
  /** Override git diff for testing — pass a list of changed paths. */
  changedPaths?: string[];
}

/**
 * Bucket a list of changed file paths into apps / packages / infra / root.
 * Exposed for unit tests.
 */
export function bucketPaths(paths: string[]): DetectedChange[] {
  const seen = new Map<string, DetectedChange>();
  for (const raw of paths) {
    const p = raw.trim();
    if (!p) continue;
    const appMatch = /^apps\/([^/]+)/.exec(p);
    if (appMatch) {
      const name = appMatch[1]!;
      const key = `app:${name}`;
      if (!seen.has(key)) {
        seen.set(key, {
          package: `@ice-nine/${name}`,
          path: `apps/${name}`,
          kind: 'app',
        });
      }
      continue;
    }
    const pkgMatch = /^packages\/([^/]+)/.exec(p);
    if (pkgMatch) {
      const name = pkgMatch[1]!;
      const key = `pkg:${name}`;
      if (!seen.has(key)) {
        seen.set(key, {
          package: `@ice-nine/${name}`,
          path: `packages/${name}`,
          kind: 'package',
        });
      }
      continue;
    }
    if (/^infra\//.test(p)) {
      const key = 'infra';
      if (!seen.has(key)) {
        seen.set(key, {
          package: '@ice-nine/infra',
          path: 'infra',
          kind: 'infra',
        });
      }
      continue;
    }
    // Root-level changes (package.json, pnpm-lock.yaml, .github/, etc.)
    const key = `root:${p.split('/')[0]}`;
    if (!seen.has(key)) {
      seen.set(key, {
        package: '<root>',
        path: p.split('/')[0]!,
        kind: 'root',
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Resolve a base ref to something git can actually diff against. CI checkouts
 * (actions/checkout with fetch-depth: 0) have `origin/main` but usually no
 * local `main` branch, so fall back to `origin/<ref>` when the ref itself
 * doesn't resolve.
 */
async function resolveBaseRef(base: string): Promise<string> {
  const candidates = base.startsWith('origin/') ? [base] : [base, `origin/${base}`];
  for (const ref of candidates) {
    const { exitCode } = await execa(
      'git',
      ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`],
      { reject: false },
    );
    if (exitCode === 0) return ref;
  }
  return base; // let git produce the real error message
}

export async function detectChanges(opts: DetectChangesOpts = {}): Promise<DetectChangesResult> {
  const base = opts.base ?? 'main';
  const head = opts.head ?? 'HEAD';
  let paths: string[];
  if (opts.changedPaths) {
    paths = opts.changedPaths;
  } else {
    const resolvedBase = await resolveBaseRef(base);
    const { stdout } = await execa('git', ['diff', '--name-only', `${resolvedBase}...${head}`]);
    paths = stdout.split(/\r?\n/);
  }
  return { base, head, changed: bucketPaths(paths) };
}

/** The five deployable Workers, in the order the CI outputs declare them. */
const WORKER_APPS = [
  'web-app-1',
  'api-app-1',
  'worker-app-1',
  'scheduler',
  'agent-1',
] as const;

/**
 * Flatten a DetectChangesResult into the `key=value` lines the
 * `.github/actions/detect-changes` composite action exposes as outputs.
 *
 * Propagation is deliberately conservative — a deploy too many is cheap, a
 * missing deploy is a stale environment:
 *   - a change under `apps/<x>`   → that app only
 *   - `packages/database`         → migrations + every app (client regenerates)
 *   - any other packages/infra/root change → every app
 */
export function toGithubOutputs(result: DetectChangesResult): string {
  const changedApps = new Set(
    result.changed
      .filter((c) => c.kind === 'app')
      .map((c) => c.path.replace(/^apps\//, '')),
  );
  const migrations = result.changed.some((c) => c.path === 'packages/database');
  const sharedChange = result.changed.some((c) => c.kind !== 'app');
  if (sharedChange) for (const app of WORKER_APPS) changedApps.add(app);

  const lines = WORKER_APPS.map(
    (app) => `${app}=${changedApps.has(app) ? 'true' : 'false'}`,
  );
  lines.push(`migrations=${migrations ? 'true' : 'false'}`);
  const services = [
    ...WORKER_APPS.filter((app) => changedApps.has(app)),
    ...(migrations ? ['migrations'] : []),
  ];
  lines.push(`services=${services.join(' ')}`);
  return lines.join('\n');
}

export function registerDetectChangesCommand(program: Command): void {
  program
    .command('detect-changes')
    .description('Detect which apps/packages changed since the base branch')
    .argument('[base]', 'base ref to diff against (same as --base)')
    .option('--base <ref>', 'base ref to diff against', 'main')
    .option('--head <ref>', 'head ref', 'HEAD')
    .option(
      '--format <format>',
      'output format: "json" or "github" (key=value lines for GITHUB_OUTPUT)',
      'json',
    )
    .action(async (baseArg: string | undefined, opts: { base: string; head: string; format: string }) => {
      try {
        const result = await detectChanges({ base: baseArg ?? opts.base, head: opts.head });
        if (opts.format === 'github') {
          process.stdout.write(`${toGithubOutputs(result)}\n`);
        } else {
          process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
        }
      } catch (err) {
        logger.error('detect-changes failed', { error: String(err) });
        process.exitCode = 1;
      }
    });
}
