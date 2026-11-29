import { describe, it, expect } from 'vitest';
import { apiFetch } from '../app/lib/api.server';

function stubFetcher(): { fetch: (req: Request) => Promise<Response>; last?: Request } {
  const holder: { fetch: (req: Request) => Promise<Response>; last?: Request } = {
    fetch: async (req: Request) => {
      holder.last = req;
      return new Response('ok', { status: 200 });
    },
  };
  return holder;
}

describe('apiFetch', () => {
  it('forwards the CF Access JWT header to the API binding', async () => {
    const api = stubFetcher();
    const request = new Request('https://dev.demo.example.com/api-ping', {
      headers: { 'cf-access-jwt-assertion': 'jwt-123' },
    });
    await apiFetch(request, { API: api as unknown as Fetcher }, '/api/things');
    expect(api.last!.url).toBe('https://api/api/things');
    expect(api.last!.headers.get('cf-access-jwt-assertion')).toBe('jwt-123');
  });

  it('omits the header when the incoming request has none', async () => {
    const api = stubFetcher();
    const request = new Request('https://dev.demo.example.com/api-ping');
    await apiFetch(request, { API: api as unknown as Fetcher }, '/api/health');
    expect(api.last!.headers.get('cf-access-jwt-assertion')).toBeNull();
  });
});
