/**
 * Small typed fetch helper — avoids re-typing `.json() as T` everywhere.
 *
 * NAMED `client.ts`, not `api.ts`: vite.config.ts's dev proxy key is the
 * string `/api`, which Vite's http-proxy-middleware matches as a PREFIX —
 * so a request for `/api.ts` (this module, served at the vite root) was
 * being forwarded to the :4400 backend and 404ing there instead of being
 * served as a source file. Discovered during Task 8 e2e verification via a
 * browser console error; renaming avoids the collision entirely.
 */
export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`${res.status} ${url}: ${text}`);
  }
  return (await res.json()) as T;
}

export function postJson<T>(url: string, body: unknown): Promise<T> {
  return fetchJson<T>(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}
