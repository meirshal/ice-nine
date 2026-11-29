import { useLoaderData, Link } from 'react-router';
import type { LoaderFunctionArgs } from 'react-router';
import { apiFetch } from '../lib/api.server';
import {
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from '@ice-nine/design-system';

interface PingResult {
  status: number;
  ok: boolean;
  body: string;
  contentType: string | null;
  error?: string;
}

export async function loader({
  request,
  context,
}: LoaderFunctionArgs): Promise<PingResult> {
  const env = context.cloudflare.env;
  try {
    // BFF: call the internal api Worker over the service binding, forwarding the
    // caller's CF Access JWT (see app/lib/api.server.ts).
    const res = await apiFetch(request, env, '/api/health', { method: 'GET' });
    const contentType = res.headers.get('content-type');
    const text = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      body: text.slice(0, 1024),
      contentType,
    };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      body: '',
      contentType: null,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export default function ApiPing() {
  const result = useLoaderData<typeof loader>();
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-12">
      <Card className="w-full max-w-xl">
        <CardHeader>
          <CardTitle>API service binding ping</CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="space-y-2 text-sm">
            <div>
              <dt className="font-semibold text-neutral-700">Status</dt>
              <dd className="text-neutral-900">
                {result.status} {result.ok ? '(ok)' : '(error)'}
              </dd>
            </div>
            <div>
              <dt className="font-semibold text-neutral-700">Content-Type</dt>
              <dd className="text-neutral-900">
                {result.contentType ?? '(none)'}
              </dd>
            </div>
            {result.error ? (
              <div>
                <dt className="font-semibold text-danger-600">Error</dt>
                <dd className="text-neutral-900">{result.error}</dd>
              </div>
            ) : null}
            <div>
              <dt className="font-semibold text-neutral-700">Body</dt>
              <dd>
                <pre className="overflow-x-auto rounded bg-neutral-100 p-3 text-xs text-neutral-900">
                  {result.body || '(empty)'}
                </pre>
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
