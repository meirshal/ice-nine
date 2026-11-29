import { serve } from '@hono/node-server';
import { api } from './server/api';

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is required (direct Neon/local connection, same as migrations).');
  process.exit(1);
}
serve({ fetch: api.fetch, port: 4400, hostname: '127.0.0.1' }, () =>
  console.log('evals-console api on :4400')
);
