/**
 * Pulumi CLI wrapper via execa.
 *
 * Stack names follow the pattern `org/<project>/<stack>`, e.g.
 *   org/ice-nine-preview/preview-pr-42
 *
 * For preview-per-PR work the stack project is `ice-nine-preview` and the
 * stack name is `preview-pr-<N>`; the working directory is `infra/src/preview`.
 */
import { execa } from 'execa';
import { readFile } from 'node:fs/promises';
import type { PulumiOutputs } from '../types.js';

export interface PulumiUpOpts {
  stack: string;
  workDir?: string;
  config?: Record<string, string>;
}

// Route pulumi's stdout to OUR stderr: `sdlc preview create`'s stdout is
// consumed by CI (`>> $GITHUB_OUTPUT`), so progress text like
// "Previewing update (...)" must never land on stdout.
const logStdio = ['ignore', process.stderr, process.stderr] as const;

export async function pulumiUp(opts: PulumiUpOpts): Promise<void> {
  const cwd = opts.workDir ?? 'infra/src/preview';
  // Ensure the stack exists (init is idempotent via -s + select).
  await execa('pulumi', ['stack', 'select', opts.stack, '--create'], {
    cwd,
    stdio: logStdio,
    reject: false,
  });
  if (opts.config) {
    for (const [k, v] of Object.entries(opts.config)) {
      await execa('pulumi', ['config', 'set', k, v, '--stack', opts.stack], {
        cwd,
        stdio: logStdio,
      });
    }
  }
  await execa('pulumi', ['up', '--yes', '--stack', opts.stack], {
    cwd,
    stdio: logStdio,
  });
}

export async function pulumiDestroy(stack: string, workDir = 'infra/src/preview'): Promise<void> {
  // destroy must FAIL LOUDLY: with reject:false a blocked deletion (e.g. a
  // queue that still had a consumer) reported success while resources leaked.
  // stack rm only runs after a clean destroy, so state is never orphaned.
  await execa('pulumi', ['destroy', '--yes', '--stack', stack], {
    cwd: workDir,
    stdio: logStdio,
  });
  await execa('pulumi', ['stack', 'rm', '--yes', stack], {
    cwd: workDir,
    stdio: logStdio,
  });
}

export async function pulumiOutputs(
  stack: string,
  workDir = 'infra/src/preview',
): Promise<PulumiOutputs> {
  const { stdout } = await execa('pulumi', ['stack', 'output', '--json', '--stack', stack], {
    cwd: workDir,
  });
  return JSON.parse(stdout) as PulumiOutputs;
}

/** Load pulumi outputs from a JSON file (used by `generate-wrangler-env`). */
export async function loadPulumiOutputsFromFile(path: string): Promise<PulumiOutputs> {
  const text = await readFile(path, 'utf-8');
  return JSON.parse(text) as PulumiOutputs;
}
