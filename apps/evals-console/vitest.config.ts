import { defineConfig } from 'vitest/config';

// Separate from vite.config.ts (which sets root: 'src/ui' for the SPA dev
// server) so `vitest run` discovers tests/**/*.test.ts from the app root.
export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
  },
});
