import { Link } from 'react-router';
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@ice-nine/design-system';

export function meta() {
  return [{ title: 'web-app-1' }];
}

export default function Index() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-12">
      <Card className="max-w-xl">
        <CardHeader>
          <CardTitle>Hello from web-app-1 on Cloudflare Workers</CardTitle>
          <CardDescription>
            React Router v7 framework mode, served by a Worker, with static
            assets uploaded to Workers Assets and bindings injected via the
            Cloudflare Vite plugin.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-neutral-600">
            This page is public. Protected routes (e.g.{' '}
            <code className="rounded bg-neutral-100 px-1 py-0.5 text-xs">
              /auth-test
            </code>
            ) call <code>requireAccess()</code> in their loader and validate the{' '}
            <code>Cf-Access-Jwt-Assertion</code> header against the team JWKS.
          </p>
        </CardContent>
        <CardFooter className="gap-2">
          <Link to="/auth-test">
            <Button variant="primary">Try auth-test</Button>
          </Link>
          <Link to="/api-ping">
            <Button variant="outline">Ping the API</Button>
          </Link>
          <Link to="/review">
            <Button variant="outline">Extraction reviews</Button>
          </Link>
        </CardFooter>
      </Card>
    </main>
  );
}
