import { useLoaderData, Link } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@ice-nine/design-system';
import { requireAccess } from '../lib/auth.server';

export async function loader({ request, context }: LoaderFunctionArgs) {
  const identity = await requireAccess(request, context.cloudflare.env);
  return {
    email: identity.email ?? null,
    groups: identity.custom?.groups ?? [],
    sub: identity.sub ?? null,
  };
}

export default function AuthTest() {
  const { email, groups, sub } = useLoaderData<typeof loader>();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-12">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle>Authenticated</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="font-semibold text-neutral-700">Email</dt>
              <dd className="text-neutral-900">{email ?? 'unknown'}</dd>
            </div>
            <div>
              <dt className="font-semibold text-neutral-700">Subject (sub)</dt>
              <dd className="font-mono text-xs text-neutral-700">
                {sub ?? 'unknown'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-neutral-700">Groups</dt>
              <dd className="text-neutral-900">
                {groups.length === 0 ? (
                  <span className="text-neutral-500">(no groups)</span>
                ) : (
                  <ul className="list-inside list-disc">
                    {groups.map((g) => (
                      <li key={g}>{g}</li>
                    ))}
                  </ul>
                )}
              </dd>
            </div>
          </dl>
          <div className="mt-6">
            <Link to="/">
              <Button variant="outline">Back home</Button>
            </Link>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
