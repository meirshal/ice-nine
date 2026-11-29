import { currentTraceparent } from '@ice-nine/otel';

/**
 * Call the internal api-app-1 Worker over its service binding, forwarding the
 * caller's CF Access JWT so api can verify identity independently (BFF auth).
 *
 * The URL host is ignored by service bindings — only path/method/body/headers
 * matter — so we use a stable `https://api` base.
 */
export async function apiFetch(
  request: Request,
  env: { API: Fetcher },
  path: string,
  init?: RequestInit & { timeoutMs?: number },
): Promise<Response> {
  const { timeoutMs = 20_000, ...rest } = init ?? {};
  const jwt = request.headers.get('cf-access-jwt-assertion');
  const headers = new Headers(rest.headers);
  if (jwt) headers.set('cf-access-jwt-assertion', jwt);
  const tp = currentTraceparent();
  if (tp) headers.set('traceparent', tp);

  // Wall-clock deadline: a service-binding call that hangs (e.g. api waiting
  // on a dead DB connection) must fail fast with a structured error instead
  // of tripping the Workers hang detector as an opaque cancellation. The
  // default sits above api-app-1's DB connect timeout (15s) so api's own
  // structured 503 wins the race when the DB is the problem.
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      env.API.fetch(new Request(`https://api${path}`, { ...rest, headers })),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error(`api ${path} timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
