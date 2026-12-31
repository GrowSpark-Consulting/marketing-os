/**
 * A business's own domain for its site (Week 4 plan day 26, decision D23 of that plan; review D1 to D6; D33, D38).
 *
 * Routes (base `/api/v1/businesses/{businessId}/sites/{siteId}`):
 *
 * | Call                                   | Body                                   | Answer                         | Who                  |
 * | -------------------------------------- | -------------------------------------- | ------------------------------ | -------------------- |
 * | `GET /domains`                         |                                        | `siteDomainListSchema`         | everyone             |
 * | `POST /domains`                        | `addDomainRequestSchema`; IK           | 201 `siteDomainSchema`         | Owner, Admin         |
 * | `GET /domains/{domainId}`              |                                        | `siteDomainSchema`             | everyone             |
 * | `PATCH /domains/{domainId}`            | `updateDomainRequestSchema`            | `siteDomainSchema`             | Owner, Admin         |
 * | `POST /domains/{domainId}/check`       | none                                   | `siteDomainSchema`             | Owner, Admin, Editor |
 * | `POST /domains/{domainId}/go-live`     | `domainGoLiveRequestSchema`; IK        | `actionResultSchema` (shared)  | Owner, Admin, Editor |
 * | `DELETE /domains/{domainId}`           | none                                   | 204 (the address is released)  | Owner, Admin         |
 *
 * - Adding a domain adds it to our `sites` Vercel project and shows the DNS records to set. A job checks them and the
 *   certificate every few minutes; `check` does it at once. The address is claimed for this business (D38) only after
 *   the check passes, so nobody can block an address that is not theirs; another business's address: 409 `domain_taken`.
 * - Going live goes only through the gateway (`domain.go_live`): Owner or Admin confirm the summary (409
 *   `confirmation_required`), an Editor's and the AI's wait in the Approvals inbox. 409 `domain_not_ready` until DNS and
 *   the certificate are good. Changing the mode or the origin of a live domain waits as a change and goes live the same
 *   way (D5).
 * - The client's own server (mode 2) must be a public address: it is looked up, and refused unless every address is public;
 *   it is looked up again when the domain goes live and regularly afterwards (D2, D3).
 *
 * Owner: Developer B.
 */
import { z } from 'zod';
import type { WEBSITE_PLATFORM_OPTIONS } from '../../shared/brain.js';
import { goLiveConfirmationFields } from '../../shared/website-actions.js';

const isoDate = z.iso.datetime({ offset: false });

/**
 * - `full_site` (mode 1): the domain and `www` point to us; we serve every page.
 * - `folder_proxy` (mode 2): the domain points to us; we serve `/blog` and `/offers` and pass everything else to the
 *   client's own server (`originHost`).
 * - `folder_rewrite` (mode 3): the client's server keeps the domain and sends `/blog` and `/offers` to us with a rewrite
 *   rule we give them.
 * - `subdomain` (fallback): `blog.abc.com` or `go.abc.com` points to us.
 */
export const DOMAIN_MODES = ['full_site', 'folder_proxy', 'folder_rewrite', 'subdomain'] as const;
export const domainModeSchema = z.enum(DOMAIN_MODES);
export type DomainMode = z.infer<typeof domainModeSchema>;

export const DOMAIN_MODE_OPTIONS = Object.freeze([
  { value: 'full_site', label: 'We host the whole website' },
  { value: 'folder_proxy', label: 'Keep your website, point your domain to us' },
  { value: 'folder_rewrite', label: 'Keep your website, add a rewrite rule' },
  { value: 'subdomain', label: 'Use a subdomain' },
] as const satisfies readonly { value: DomainMode; label: string }[]);

/** For the scanned site platform (Brain `website.platform`), the modes to show first. No site: `full_site` first. */
export const RECOMMENDED_DOMAIN_MODES: Readonly<
  Record<(typeof WEBSITE_PLATFORM_OPTIONS)[number]['value'] | 'none', readonly DomainMode[]>
> = Object.freeze({
  none: ['full_site', 'subdomain'],
  wordpress: ['folder_rewrite', 'folder_proxy', 'subdomain', 'full_site'],
  wix: ['subdomain', 'full_site'],
  shopify: ['subdomain', 'full_site'],
  squarespace: ['subdomain', 'full_site'],
  webflow: ['folder_proxy', 'subdomain', 'full_site'],
  other: ['folder_rewrite', 'folder_proxy', 'subdomain', 'full_site'],
});

/** Names that are never a customer's (D6); the platform's own domain is refused by the API from its settings. */
const RESERVED_SUFFIXES = [
  'localhost',
  'local',
  'internal',
  'lan',
  'home',
  'arpa',
  'onion',
  'invalid',
  'test',
];

/**
 * A host name as people type it, returned in one form: lower case, no dot at the end, `xn--…` for letters outside a–z
 * (the same form as `domain_claims`, D38). null: not a host name we accept. No scheme, path, port, user name or IP address,
 * at least one dot, no reserved name.
 */
export function normaliseHostName(input: string): string | null {
  const typed = input.trim().toLowerCase().replace(/\.$/, '');
  if (typed === '' || typed.length > 253) return null;
  if (/[/:@?#\\\s%]/.test(typed)) return null;
  let host: string;
  try {
    host = new URL(`https://${typed}/`).hostname;
  } catch {
    return null;
  }
  if (host.startsWith('[') || /^\d+(?:\.\d+){3}$/.test(host)) return null;
  const labels = host.split('.');
  if (labels.length < 2) return null;
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null;
  if (/^\d+$/.test(labels.at(-1) ?? '')) return null;
  if (RESERVED_SUFFIXES.includes(labels.at(-1) ?? '')) return null;
  return host;
}

export const hostNameSchema = z
  .string()
  .max(300)
  .transform((value, ctx) => {
    const host = normaliseHostName(value);
    if (host === null) {
      ctx.addIssue({
        code: 'custom',
        message: 'Type a domain like abc.com or www.abc.com, without https:// or a path.',
      });
      return z.NEVER;
    }
    return host;
  });

export const DNS_RECORD_TYPES = ['A', 'AAAA', 'CNAME', 'TXT'] as const;

/** A DNS record to set at the domain's registrar, exactly as Vercel asks for it, and whether we see it. */
export const dnsRecordSchema = z.strictObject({
  type: z.enum(DNS_RECORD_TYPES),
  /** `@` for the domain itself, else the part before it (`www`, `_vercel`). */
  name: z.string(),
  value: z.string(),
  status: z.enum(['ok', 'missing', 'wrong']),
});
export type DnsRecord = z.infer<typeof dnsRecordSchema>;

/** Servers we write a ready-to-paste rule for (mode 3). */
export const REWRITE_TARGETS = ['nginx', 'apache', 'vercel', 'netlify', 'wordpress'] as const;

/** Made only from checked values (the host name, our address), so a domain cannot add lines to somebody's config. */
export const rewriteRuleSchema = z.strictObject({
  target: z.enum(REWRITE_TARGETS),
  label: z.string(),
  /** Plain text to paste: show it in a code block, never as HTML. */
  text: z.string(),
});

export const DOMAIN_VERIFICATION_STATES = ['pending', 'verified', 'failed'] as const;
export const DOMAIN_SSL_STATES = ['pending', 'issued', 'failed'] as const;
/** `waiting_approval`: read the approval by `approvalId`. `going_live`: queued. */
export const DOMAIN_LIVE_STATES = ['not_live', 'waiting_approval', 'going_live', 'live'] as const;

export const siteDomainSchema = z.strictObject({
  id: z.uuid(),
  siteId: z.uuid(),
  /** In its one form (`normaliseHostName`). */
  domain: z.string(),
  mode: domainModeSchema,
  modeLabel: z.string(),
  /** Mode 2: the client's own server. */
  originHost: z.string().nullable(),
  verification: z.enum(DOMAIN_VERIFICATION_STATES),
  ssl: z.enum(DOMAIN_SSL_STATES),
  live: z.enum(DOMAIN_LIVE_STATES),
  approvalId: z.uuid().nullable(),
  dnsRecords: z.array(dnsRecordSchema),
  /** Mode 3 only; empty otherwise. */
  rewriteRules: z.array(rewriteRuleSchema),
  /** Null when it can go live; else what is missing, in a sentence for the user ("Add the DNS record first."). */
  notReadyReason: z.string().nullable(),
  /** A change of mode or origin of a live domain that waits to go live (D5); null: none. */
  pendingChange: z
    .strictObject({ mode: domainModeSchema, originHost: z.string().nullable() })
    .nullable(),
  lastCheckedAt: isoDate.nullable(),
  liveAt: isoDate.nullable(),
  createdAt: isoDate,
});
export type SiteDomain = z.infer<typeof siteDomainSchema>;

export const siteDomainListSchema = z.strictObject({
  data: z.array(siteDomainSchema),
  nextCursor: z.null(),
  /** The modes to offer first, from the scanned site platform. */
  recommendedModes: z.array(domainModeSchema),
});
export type SiteDomainList = z.infer<typeof siteDomainListSchema>;

const originRule = {
  check: (body: { mode: DomainMode; originHost: string | null }) =>
    (body.mode === 'folder_proxy') === (body.originHost !== null),
  message: 'The address of your own server is needed for this mode, and only for it.',
};

export const addDomainRequestSchema = z
  .strictObject({
    domain: hostNameSchema,
    mode: domainModeSchema,
    originHost: hostNameSchema.nullable().default(null),
  })
  .refine(originRule.check, { error: originRule.message, path: ['originHost'] });
export type AddDomainRequest = z.input<typeof addDomainRequestSchema>;

export const updateDomainRequestSchema = z
  .strictObject({
    mode: domainModeSchema,
    originHost: hostNameSchema.nullable().default(null),
  })
  .refine(originRule.check, { error: originRule.message, path: ['originHost'] });
export type UpdateDomainRequest = z.input<typeof updateDomainRequestSchema>;

export const domainGoLiveRequestSchema = z.strictObject({ ...goLiveConfirmationFields });
export type DomainGoLiveRequest = z.infer<typeof domainGoLiveRequestSchema>;

/** 409 `details.reason` of the domain routes, besides `domain_taken` (D38) and `WEBSITE_CONFLICT_REASONS`. */
export const DOMAIN_CONFLICT_REASONS = [
  /** This site already has the domain. */
  'domain_exists',
] as const;

/**
 * The check page (day 26): the renderer answers this path on every host with `domainCheckBody(host)`, the host it was asked
 * for. Under `/offers`, so a rewrite rule (mode 3) sends it to us too. Fetched over HTTPS through a customer's domain, it
 * shows that DNS or the rewrite rule works and that the certificate is valid.
 */
export const DOMAIN_CHECK_PATH = '/offers/.well-known/marketing-os-check';

export function domainCheckBody(host: string): string {
  return `marketing-os-check ${host}`;
}

/** 400 `details.reason`: the client's own server is not a public address (D2). Show `message`. */
export const ORIGIN_NOT_PUBLIC_REASON = 'origin_not_public';

// ---- Shared by the API, the worker and the screen ---------------------------------------------------------------------

/** What a domain's state means for going live: null when it can, else the step that is missing, in a sentence. */
export function domainNotReadyReason(domain: {
  mode: DomainMode;
  verification: (typeof DOMAIN_VERIFICATION_STATES)[number];
  ssl: (typeof DOMAIN_SSL_STATES)[number];
}): string | null {
  if (domain.verification === 'failed') {
    return domain.mode === 'folder_proxy'
      ? 'The address of your own server is not a public address, so visitors cannot be sent there. Check it and save it again.'
      : 'This address cannot be used here. Remove it and add another one.';
  }
  if (domain.verification === 'pending') {
    return domain.mode === 'folder_rewrite'
      ? 'Add the rewrite rule to your server, then check again.'
      : 'Add the DNS records shown at your domain provider, then check again. Changes can take a few hours to show.';
  }
  if (domain.ssl !== 'issued') {
    return 'The security certificate is not ready yet. It usually comes a few minutes after the DNS records work.';
  }
  return null;
}

const SAFE_HOST = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/;

/**
 * The ready-to-paste rules of mode 3: `/blog` and `/offers` of the client's server go to `targetHost`, our host for that
 * domain, with that host as the `Host` header. Built only from `targetHost`, which must be a plain host name; anything
 * else gives no rules, so nothing a person typed can end up in a server's config.
 */
export function domainRewriteRules(targetHost: string): z.infer<typeof rewriteRuleSchema>[] {
  if (!SAFE_HOST.test(targetHost) || targetHost.includes('..')) return [];
  const t = targetHost;
  return [
    {
      target: 'nginx',
      label: 'Nginx',
      text: [
        'location ~ ^/(blog|offers)(/|$) {',
        `    proxy_pass https://${t};`,
        `    proxy_set_header Host ${t};`,
        '    proxy_ssl_server_name on;',
        '}',
      ].join('\n'),
    },
    {
      target: 'apache',
      label: 'Apache',
      text: [
        'SSLProxyEngine on',
        'ProxyPreserveHost Off',
        `ProxyPass "/blog" "https://${t}/blog"`,
        `ProxyPassReverse "/blog" "https://${t}/blog"`,
        `ProxyPass "/offers" "https://${t}/offers"`,
        `ProxyPassReverse "/offers" "https://${t}/offers"`,
      ].join('\n'),
    },
    {
      target: 'vercel',
      label: 'Vercel (vercel.json)',
      text: JSON.stringify(
        {
          rewrites: [
            { source: '/blog', destination: `https://${t}/blog` },
            { source: '/blog/:path*', destination: `https://${t}/blog/:path*` },
            { source: '/offers', destination: `https://${t}/offers` },
            { source: '/offers/:path*', destination: `https://${t}/offers/:path*` },
          ],
        },
        null,
        2,
      ),
    },
    {
      target: 'netlify',
      label: 'Netlify (_redirects)',
      text: [
        `/blog         https://${t}/blog          200!`,
        `/blog/*       https://${t}/blog/:splat   200!`,
        `/offers       https://${t}/offers        200!`,
        `/offers/*     https://${t}/offers/:splat 200!`,
      ].join('\n'),
    },
    {
      target: 'wordpress',
      label: 'WordPress (.htaccess, above the WordPress lines; your host must allow proxying)',
      text: [
        '<IfModule mod_rewrite.c>',
        'RewriteEngine On',
        'SSLProxyEngine on',
        `RewriteRule ^(blog|offers)(/.*)?$ https://${t}/$1$2 [P,L]`,
        '</IfModule>',
      ].join('\n'),
    },
  ];
}
