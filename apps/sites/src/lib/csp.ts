/**
 * The script policy of customers' pages (Week 4 plan day 28, security pass: stored section content cannot run scripts).
 *
 * Every page gets a new nonce in the proxy. Next.js puts it on its own scripts; a script without it does not run, so
 * nothing that got into a page's content can run, even if escaping ever failed. `'strict-dynamic'` lets the scripts we
 * trust load the Meta Pixel and GA4 (`components/tracking.tsx` adds them only for valid IDs, from Meta's and Google's own
 * addresses). `https:` is only for old browsers that ignore `'strict-dynamic'`.
 */
export function contentSecurityPolicy(nonce: string, options: { development?: boolean } = {}): string {
  const script = [
    "'self'",
    `'nonce-${nonce}'`,
    "'strict-dynamic'",
    'https:',
    ...(options.development === true ? ["'unsafe-eval'"] : []),
  ];
  return [
    "default-src 'self'",
    `script-src ${script.join(' ')}`,
    // next/font and React put small style blocks in the page.
    "style-src 'self' 'unsafe-inline' https:",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data: https:",
    // Forms post to our API (SITES_API_ORIGIN); Pixel and GA4 report to Meta and Google.
    "connect-src 'self' https:",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ');
}

/** A nonce: 16 random bytes, base64. */
export function newNonce(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64');
}
