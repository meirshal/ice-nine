import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
  index('routes/_index.tsx'),
  route('auth-test', 'routes/auth-test.tsx'),
  route('api-ping', 'routes/api-ping.tsx'),
  route('chat', 'routes/chat.tsx'),
  route('review', 'routes/review.tsx'),
] satisfies RouteConfig;
