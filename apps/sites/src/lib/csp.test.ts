import { describe, expect, it } from 'vitest';
import { contentSecurityPolicy, newNonce } from './csp';

describe('script policy', () => {
  it('lets only nonced scripts run, and no inline script or eval in production', () => {
    const policy = contentSecurityPolicy('abc');
    const script = policy.split('; ').find((d) => d.startsWith('script-src ')) ?? '';
    expect(script).toBe("script-src 'self' 'nonce-abc' 'strict-dynamic' https:");
    expect(script).not.toContain('unsafe-inline');
    expect(script).not.toContain('unsafe-eval');
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("object-src 'none'");
    expect(contentSecurityPolicy('abc', { development: true })).toContain("'unsafe-eval'");
  });

  it('makes a new nonce each time', () => {
    expect(newNonce()).not.toBe(newNonce());
    expect(newNonce()).toMatch(/^[A-Za-z0-9+/]{22}==$/);
  });
});
