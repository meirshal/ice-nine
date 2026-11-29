import { describe, expect, it } from 'vitest';
import { cronJobs } from '../src/cron-jobs';
// Vite ?raw import — tests run in workerd with no filesystem access.
// @ts-expect-error no module declaration for ?raw imports
import source from '../wrangler.jsonc?raw';

/**
 * CI regenerates every env block in wrangler.jsonc from the
 * __preview_template on EVERY deploy (dev/staging/prod included), so a cron
 * registered in code but missing from the template silently never fires in
 * any deployed environment. This pins the contract: template crons must be a
 * superset of every registered cron spec.
 */
describe('wrangler __preview_template crons', () => {
  it('covers every registered cron-job spec', () => {
    const block = /\/\/ __preview_template:start\n([\s\S]*?)\/\/ __preview_template:end/.exec(
      source as string,
    );
    expect(block, 'template markers missing').toBeTruthy();
    const template = JSON.parse(block![1]!.replaceAll(/^\s*\/\/ ?/gm, '')) as {
      triggers: { crons: string[] };
      vars: Record<string, string>;
    };
    for (const spec of cronJobs.keys()) {
      expect(
        template.triggers.crons,
        `cron '${spec}' registered in code but absent from __preview_template`,
      ).toContain(spec);
    }
    // cost-collect additionally needs the account id var to survive regeneration.
    expect(Object.keys(template.vars)).toContain('CF_ACCOUNT_ID');
  });
});
