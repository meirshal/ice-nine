import { describe, it, expect } from 'vitest';
import { applySecurityHeaders } from '../app/entry.server';

describe('applySecurityHeaders', () => {
  it('sets the security response headers', () => {
    const headers = new Headers({ 'Content-Type': 'text/html' });
    applySecurityHeaders(headers);

    expect(headers.get('X-Frame-Options')).toBe('DENY');
    expect(headers.get('Content-Security-Policy')).toBe("frame-ancestors 'none'");
    expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headers.get('Permissions-Policy')).toBe(
      'geolocation=(), microphone=(), camera=()',
    );
  });

  it('does not overwrite headers already present', () => {
    const headers = new Headers({ 'X-Frame-Options': 'SAMEORIGIN' });
    applySecurityHeaders(headers);

    expect(headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
    // others still get applied
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
