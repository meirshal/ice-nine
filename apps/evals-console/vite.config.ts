import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// Local-only dev server for the evals console UI. The JSON API runs
// separately (src/server.ts, port 4400 via @hono/node-server); this Vite
// dev server serves the React SPA on 4401 and proxies /api to it.
export default defineConfig({
  root: 'src/ui',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // shadcn/AI Elements components import via the "@/" alias.
      '@': fileURLToPath(new URL('./src/ui', import.meta.url)),
    },
  },
  server: {
    port: 4401,
    proxy: {
      '/api': 'http://localhost:4400',
    },
  },
  build: {
    outDir: '../../dist',
    emptyOutDir: true,
  },
});
