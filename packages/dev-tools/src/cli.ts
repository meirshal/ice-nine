/**
 * Entry point for the `sdlc` CLI.
 *
 * Bundled to `bin/sdlc.js` via esbuild; do not import this file directly
 * from other packages — use the shipped binary or `pnpm dev` (tsx).
 */
import { Command } from 'commander';
import { registerPreviewCommand } from './commands/preview.js';
import { registerGenerateWranglerEnvCommand } from './commands/generate-wrangler-env.js';
import { registerDetectChangesCommand } from './commands/detect-changes.js';
import { registerNeonCommand } from './commands/neon.js';
import { registerEnvCommand } from './commands/env.js';
import { registerFetchClaudeTicketsCommand } from './commands/fetch-claude-tickets.js';
import { registerBootstrapCommand } from './commands/bootstrap.js';
import { registerDeployCommand } from './commands/deploy.js';
import { registerEvalsCommand } from './commands/evals-seed.js';
import { logger } from './lib/logger.js';

const program = new Command();
program
  .name('sdlc')
  .description('Internal SDLC CLI for the Cloudflare-native template')
  .version('0.0.0');

registerPreviewCommand(program);
registerGenerateWranglerEnvCommand(program);
registerDetectChangesCommand(program);
registerNeonCommand(program);
registerEnvCommand(program);
registerFetchClaudeTicketsCommand(program);
registerBootstrapCommand(program);
registerDeployCommand(program);
registerEvalsCommand(program);

program.parseAsync(process.argv).catch((err) => {
  logger.error('sdlc failed', { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
