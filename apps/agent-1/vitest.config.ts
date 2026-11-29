import { defineConfig } from 'vitest/config';
import path from 'node:path';

/**
 * agent-1 vitest config — Node environment.
 *
 * The previous shape used `@cloudflare/vitest-pool-workers` (workerd-backed
 * pool), but that pool can't resolve `@flue/runtime`'s transitive CJS deps
 * (`ajv`'s dynamic `require('./refs/data.json')`, `partial-json`'s CJS-style
 * named export shape). Those issues are workerd-specific.
 *
 * The current M9-era tests are import-shape smoke tests against the Flue
 * agent factory, workflow module, and Worker entry — they don't need workerd.
 * Running them under Node's vitest environment avoids the entire CJS/ESM
 * interop fight and aligns with the pattern used by `apps/web-app-1`.
 *
 * The Worker entry imports `cloudflare:workers` for `DurableObject` (used by
 * the 503-stub DO classes) and `@flue/runtime/cloudflare` (which re-exports
 * `FlueRegistry`, itself a DO) — both pull in `cloudflare:workers`. Node
 * can't resolve that virtual module, so:
 *   1. We alias the `cloudflare:workers` specifier to a tiny shim that
 *      provides a `DurableObject` stand-in class.
 *   2. We inline `@flue/runtime` via `server.deps.inline` so vite — and not
 *      Node's ESM loader — transforms it, which lets the alias actually take
 *      effect against the third-party `import "cloudflare:workers"` lines.
 *
 * `app.test.ts` only checks the re-export shape (functions present), not that
 * the DO classes implement the real DO contract.
 *
 * If a future test needs to exercise real Hyperdrive / R2 / Queue bindings,
 * either:
 *   - mock those at the import boundary (recommended), or
 *   - move that specific test into a separate `*.workers.test.ts` file with
 *     its own workers-pool config and the CJS/ESM workarounds re-applied.
 */
export default defineConfig({
  resolve: {
    alias: {
      'cloudflare:workers': path.resolve(
        __dirname,
        'tests/shims/cloudflare-workers.ts',
      ),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    server: {
      deps: {
        // Force vite to transform Flue's dist (and friends) so the
        // `cloudflare:workers` alias above intercepts their imports.
        // `@cloudflare/codemode` is pulled in by the project-owned
        // `src/connectors/cloudflare-shell.ts` connector and also imports
        // `cloudflare:workers`, so it needs the same inline treatment.
        inline: [
          '@flue/runtime',
          '@flue/sdk',
          'hono',
          'jose',
          '@cloudflare/codemode',
          '@cloudflare/shell',
        ],
      },
    },
  },
});
