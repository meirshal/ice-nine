import type { Config } from '@react-router/dev/config';

// web-app-1 is the single public Worker (front door). It owns the whole
// hostname, so the app is mounted at the root. `/agent/*` and `/workflows/*`
// are intercepted in workers/app.ts and proxied to agent-1 before React Router
// sees them (see workers/routing.ts), so those paths never collide with app
// routes — which is why the chat UI page lives at `/chat`, not `/agent`.
export default {
  ssr: true,
  basename: '/',
  future: {
    unstable_optimizeDeps: true,
  },
} satisfies Config;
