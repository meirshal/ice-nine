import { defineConfig } from 'vite';
import { reactRouter } from '@react-router/dev/vite';
import { cloudflare } from '@cloudflare/vite-plugin';
import tsconfigPaths from 'vite-tsconfig-paths';

// Override Vite's default build.outDir to 'build' so the cloudflare plugin and
// React Router agree: cloudflare writes `build/<environment>` (client / ssr),
// React Router framework reads `build/client` and `build/server`. The 'ssr'
// environment name lines up via getServerBuildDirectory() in the RR plugin.
export default defineConfig({
  build: {
    outDir: 'build',
  },
  environments: {
    ssr: {
      build: {
        outDir: 'build/server',
      },
    },
    client: {
      build: {
        outDir: 'build/client',
      },
    },
  },
  plugins: [
    cloudflare({ viteEnvironment: { name: 'ssr' } }),
    reactRouter(),
    tsconfigPaths(),
  ],
  server: {
    port: 3001,
  },
});
