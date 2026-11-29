import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  isRouteErrorResponse,
  useLoaderData,
  useRouteError,
} from 'react-router';
import type { LinksFunction, LoaderFunctionArgs } from 'react-router';
import tailwindStylesUrl from './styles/tailwind.css?url';

export const links: LinksFunction = () => [
  { rel: 'stylesheet', href: tailwindStylesUrl },
];

// Expose a curated subset of bindings as `window.__ENV__` for client code.
// Replaces the AWS `replace-env.sh` + `window.__ENV__` placeholder dance.
export async function loader({ context }: LoaderFunctionArgs) {
  const env = context.cloudflare.env;
  return {
    publicEnv: {
      INFR_ENV: env.INFR_ENV,
      PUBLIC_API_URL: env.PUBLIC_API_URL,
      CF_ACCESS_TEAM: env.CF_ACCESS_TEAM,
    },
  };
}

export function Layout({ children }: { children: React.ReactNode }) {
  const data = useLoaderData<typeof loader>() as
    | { publicEnv: Record<string, string> }
    | undefined;
  const publicEnv = data?.publicEnv ?? {};
  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>web-app-1</title>
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <script
          dangerouslySetInnerHTML={{
            __html: `window.__ENV__ = ${JSON.stringify(publicEnv)};`,
          }}
        />
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  return <Outlet />;
}

export function ErrorBoundary() {
  const error = useRouteError();
  const status = isRouteErrorResponse(error) ? error.status : 500;
  const message = isRouteErrorResponse(error)
    ? error.statusText || error.data
    : error instanceof Error
      ? error.message
      : 'Unknown error';
  return (
    <main className="flex min-h-screen flex-col items-center justify-center p-12">
      <h1 className="text-3xl font-bold text-neutral-900">{status}</h1>
      <p className="mt-4 text-neutral-600">{String(message)}</p>
    </main>
  );
}
