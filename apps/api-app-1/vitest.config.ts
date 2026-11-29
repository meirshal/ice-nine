import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

export default defineWorkersConfig({
  test: {
    // Inline ESM deps so workerd's strict ESM resolver doesn't choke on
    // CJS/ESM-dual packages that get pulled in via pnpm symlinks.
    server: {
      deps: {
        inline: ['zod', 'jose', 'hono'],
      },
    },
    poolOptions: {
      workers: {
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          // Override bindings that have placeholder IDs in wrangler.jsonc so
          // tests don't talk to real Cloudflare resources.
          // Hyperdrive isn't supported by miniflare yet; tests that need DB
          // access are expected to mock `getDb` directly.
          compatibilityDate: '2024-12-30',
          compatibilityFlags: ['nodejs_compat'],
        },
      },
    },
  },
});
