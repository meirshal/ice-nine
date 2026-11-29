/**
 * `sdlc env scaffold` — interactive prompt to create a fresh `.env.local.example`.
 *
 * We deliberately avoid reading the user's actual `.env.local`; this command
 * only WRITES a template file with empty placeholders.
 */
import { Command } from 'commander';
import { writeFile, access } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { logger } from '../lib/logger.js';

const EXPECTED_VARS = [
  ['CLOUDFLARE_API_TOKEN', 'wrangler / Cloudflare API auth'],
  ['CLOUDFLARE_ACCOUNT_ID', 'Cloudflare account'],
  ['NEON_API_KEY', 'Neon control-plane API'],
  ['NEON_PROJECT_ID', 'Neon project for this template'],
  ['DESCOPE_PROJECT_ID', 'Descope project identifier'],
  ['DESCOPE_MANAGEMENT_KEY', 'Descope management key (SECRET)'],
  ['R2_ACCESS_KEY_ID', 'R2 S3-compatible access key'],
  ['R2_SECRET_ACCESS_KEY', 'R2 S3-compatible secret (SECRET)'],
  ['PULUMI_CONFIG_PASSPHRASE', 'Pulumi state encryption passphrase (SECRET)'],
] as const;

export function registerEnvCommand(program: Command): void {
  const cmd = program.command('env').description('Local env-file helpers');

  cmd
    .command('scaffold')
    .description('Write .env.local.example to repo root (or chosen path)')
    .option('--out <path>', 'output file path', '.env.local.example')
    .option('--yes', 'non-interactive — write without prompting', false)
    .action(async (opts: { out: string; yes: boolean }) => {
      const outPath = resolve(process.cwd(), opts.out);
      const exists = await access(outPath).then(() => true).catch(() => false);
      if (exists && !opts.yes) {
        const rl = createInterface({ input: process.stdin, output: process.stderr });
        const answer = (await rl.question(`${outPath} exists. Overwrite? [y/N] `)).trim().toLowerCase();
        rl.close();
        if (answer !== 'y' && answer !== 'yes') {
          logger.warn('Aborted');
          return;
        }
      }
      const body = renderTemplate();
      await writeFile(outPath, body, 'utf-8');
      logger.success('Wrote env scaffold', { file: outPath });
    });
}

function renderTemplate(): string {
  const lines = [
    '# .env.local.example — fill in values and rename to .env.local',
    '# DO NOT commit .env.local. .gitignore covers it at the repo root.',
    '',
  ];
  for (const [name, desc] of EXPECTED_VARS) {
    lines.push(`# ${desc}`);
    lines.push(`${name}=`);
    lines.push('');
  }
  return lines.join('\n');
}
