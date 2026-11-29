import { describe, expect, it } from 'vitest';
import { api } from '../src/server/api';

/** DNS-rebinding guard: the API must refuse any Host that isn't a
 * genuinely-local origin, BEFORE any route (or DB access) runs. */
describe('host guard', () => {
  it('rejects a rebound (attacker) Host with 403', async () => {
    const res = await api.request('http://evil.example/api/report', {
      headers: { host: 'evil.example' },
    });
    expect(res.status).toBe(403);
  });

  it('rejects a missing Host', async () => {
    const res = await api.request('/api/report');
    expect(res.status).toBe(403);
  });

  it('accepts localhost:4400 (direct) and localhost:4401 (Vite proxy) hosts', async () => {
    // Unknown path avoids touching the DB — 404 proves the guard passed.
    for (const host of ['localhost:4400', '127.0.0.1:4400', 'localhost:4401']) {
      const res = await api.request('http://x/definitely-not-a-route', { headers: { host } });
      expect(res.status).toBe(404);
    }
  });

  it('rejects cross-site requests via Sec-Fetch-Site even with a local Host', async () => {
    const res = await api.request('http://x/api/report', {
      method: 'POST',
      headers: { host: '127.0.0.1:4400', 'sec-fetch-site': 'cross-site' },
    });
    expect(res.status).toBe(403);
  });

  it('rejects a foreign Origin (and Origin: null) even with a local Host', async () => {
    for (const origin of ['https://evil.example', 'null']) {
      const res = await api.request('http://x/api/report', {
        method: 'POST',
        headers: { host: '127.0.0.1:4400', origin },
      });
      expect(res.status).toBe(403);
    }
  });

  it('accepts same-origin browser requests and the Vite SPA origin', async () => {
    const res = await api.request('http://x/nope', {
      headers: { host: 'localhost:4401', 'sec-fetch-site': 'same-origin', origin: 'http://localhost:4401' },
    });
    expect(res.status).toBe(404);
  });
});
