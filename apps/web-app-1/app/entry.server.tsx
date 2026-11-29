import type { AppLoadContext, EntryContext } from "react-router";
import { ServerRouter } from "react-router";
import { renderToReadableStream } from "react-dom/server";

const ABORT_DELAY = 10000;

// Cheap, always-safe security response headers. Intentionally NOT a full
// default-src/script-src CSP — only frame-ancestors 'none' for clickjacking
// defense (a restrictive CSP would need app-wide testing and break the RR app).
const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "Content-Security-Policy": "frame-ancestors 'none'",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Content-Type-Options": "nosniff",
  "Permissions-Policy": "geolocation=(), microphone=(), camera=()",
};

export function applySecurityHeaders(headers: Headers) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    if (!headers.has(name)) headers.set(name, value);
  }
}

export default async function handleRequest(
  request: Request,
  responseStatusCode: number,
  responseHeaders: Headers,
  routerContext: EntryContext,
  _loadContext: AppLoadContext,
) {
  const controller = new AbortController();
  const abortTimer = setTimeout(() => controller.abort(), ABORT_DELAY);

  const body = await renderToReadableStream(
    <ServerRouter context={routerContext} url={request.url} />,
    {
      signal: controller.signal,
      onError(error: unknown) {
        responseStatusCode = 500;
        console.error(error);
      },
    },
  );

  body.allReady.finally(() => clearTimeout(abortTimer));

  responseHeaders.set("Content-Type", "text/html");
  applySecurityHeaders(responseHeaders);
  return new Response(body, {
    status: responseStatusCode,
    headers: responseHeaders,
  });
}
