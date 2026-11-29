/**
 * `sdlc neon <subcommand>` — wraps the database package's neon-branch script.
 *
 * Subcommands:
 *   sdlc neon branch:create --pr <N>      # creates `preview/preview-pr-<N>`
 *   sdlc neon branch:delete --pr <N>      # deletes `preview/preview-pr-<N>`
 *   sdlc neon url --env <env>             # prints connection URL for env
 *
 * We shell out to `pnpm --filter @ice-nine/database neon:branch:*` rather
 * than re-implementing the script in two places. The database package is
 * the source of truth for branch naming + URL retrieval.
 */
import { Command } from 'commander';
import { execa } from 'execa';
import { previewSlugForPr } from './preview.js';

async function runDbScript(script: string, args: string[]): Promise<void> {
  await execa('pnpm', ['--filter', '@ice-nine/database', script, ...args], {
    stdio: 'inherit',
  });
}

export function registerNeonCommand(program: Command): void {
  const cmd = program.command('neon').description('Neon branch helpers');

  cmd
    .command('branch:create')
    .description('Create a Neon branch for a preview PR')
    .requiredOption('--pr <number>', 'pull request number')
    .action(async (opts: { pr: string }) => {
      const slug = previewSlugForPr(opts.pr);
      await runDbScript('neon:branch:create', ['--', '--name', `preview/${slug}`]);
    });

  cmd
    .command('branch:delete')
    .description('Delete a Neon branch for a preview PR')
    .requiredOption('--pr <number>', 'pull request number')
    .action(async (opts: { pr: string }) => {
      const slug = previewSlugForPr(opts.pr);
      await runDbScript('neon:branch:delete', ['--', '--name', `preview/${slug}`]);
    });

  cmd
    .command('url')
    .description('Print the connection URL for a Neon branch / env')
    .requiredOption('--env <env>', 'environment name (dev|staging|prod|preview-pr-<N>)')
    .action(async (opts: { env: string }) => {
      await runDbScript('neon:branch:get-url', ['--', '--env', opts.env]);
    });
}
