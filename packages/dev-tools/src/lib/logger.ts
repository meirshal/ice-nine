/**
 * Tiny structured logger.
 *
 * All messages go to stderr so stdout stays machine-parseable
 * (slugs, JSON output, etc.).
 */
import chalk from 'chalk';

export const logger = {
  info(message: string, data?: Record<string, unknown>): void {
    process.stderr.write(`${chalk.cyan('[sdlc]')} ${message}${fmt(data)}\n`);
  },
  warn(message: string, data?: Record<string, unknown>): void {
    process.stderr.write(`${chalk.yellow('[sdlc]')} ${message}${fmt(data)}\n`);
  },
  error(message: string, data?: Record<string, unknown>): void {
    process.stderr.write(`${chalk.red('[sdlc]')} ${message}${fmt(data)}\n`);
  },
  success(message: string, data?: Record<string, unknown>): void {
    process.stderr.write(`${chalk.green('[sdlc]')} ${message}${fmt(data)}\n`);
  },
};

function fmt(data?: Record<string, unknown>): string {
  if (!data || Object.keys(data).length === 0) return '';
  return ' ' + JSON.stringify(data);
}
