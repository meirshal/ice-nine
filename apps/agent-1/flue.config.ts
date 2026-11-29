// Flue project config — defaults are fine for now. `defineConfig` moved from
// `@flue/runtime/config` (spec) to `@flue/cli/config` in 0.9.x.
import { defineConfig } from '@flue/cli/config';

export default defineConfig({ target: 'cloudflare' });
