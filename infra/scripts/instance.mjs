// @ts-check
/**
 * Client-instance runbook as a script (Week 2 plan day 14; V1 plan 9.4; infra/new-instance.md).
 *
 *   pnpm instance:new    -- --instance <name> --env production|staging --dry-run [--web-domain <host>] [--api-domain <host>]
 *   pnpm instance:delete -- --instance <name> --env production|staging --dry-run
 *
 * Today ONLY --dry-run exists: it prints every step, the exact commands or dashboard clicks, the
 * values to set, and an ESTIMATED monthly cost per resource. It creates nothing and calls no
 * provider API (cost rule of 26 Dec 2026: Render and R2 are not purchased yet). Without --dry-run
 * the script refuses. A live mode is added only when the team decides to automate a step, one
 * provider at a time, with its own review.
 *
 * Prices: from each provider's official pricing page, checked on PRICES_CHECKED. They are
 * estimates: re-check the page before relying on a number (docs/ops/cost-and-limits.md).
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PRICES_CHECKED = '26 Dec 2026';

/**
 * Must match TEMP_LIFECYCLE_RULES in packages/storage/src/keys.ts (packages/storage keys.test.ts
 * compares them).
 */
export const TEMP_LIFECYCLE = Object.freeze([
  { prefix: 'exports/', expireDays: 1 },
  { prefix: 'imports/', expireDays: 7 },
  { prefix: 'import-reports/', expireDays: 7 },
]);

/** Official pricing pages (USD). `perInstance` false = shared by every instance (team or account level). */
export const PRICES = Object.freeze({
  renderService: {
    usd: 7,
    what: 'Render web service or worker, plan 0.5c-512mb',
    url: 'https://render.com/pricing',
  },
  renderKeyValuePaid: {
    usd: 10,
    what: 'Render Key Value 256mb (persistence)',
    url: 'https://render.com/pricing',
  },
  renderKeyValueFree: {
    usd: 0,
    what: 'Render Key Value free (25 MB, no persistence)',
    url: 'https://render.com/pricing',
  },
  renderWorkspacePro: {
    usd: 25,
    what: 'Render Pro workspace (flat, all instances; Hobby is $0 with 1 seat)',
    url: 'https://render.com/pricing',
  },
  supabasePro: {
    usd: 25,
    what: 'Supabase Pro (includes $10 compute credit = one Micro instance)',
    url: 'https://supabase.com/pricing',
  },
  supabasePitr7: {
    usd: 100,
    what: 'Supabase Point-in-Time Recovery, 7 days',
    url: 'https://supabase.com/pricing',
  },
  supabaseFree: {
    usd: 0,
    what: 'Supabase Free (500 MB, pauses after 1 week idle, 2 free projects per organization)',
    url: 'https://supabase.com/pricing',
  },
  vercelPro: {
    usd: 20,
    what: 'Vercel Pro, per member (shared team; Hobby is personal, non-commercial)',
    url: 'https://vercel.com/pricing',
  },
  r2StorageGb: {
    usd: 0.015,
    what: 'R2 Standard per GB-month above 10 GB free (0.0185 from 1 Jan 2027 new / 15 Mar 2027 existing accounts)',
    url: 'https://developers.cloudflare.com/r2/pricing/',
  },
  clerkFree: {
    usd: 0,
    what: 'Clerk Free: up to 50,000 monthly retained users per app (Pro $25/month)',
    url: 'https://clerk.com/pricing',
  },
  resendFree: {
    usd: 0,
    what: 'Resend Free: 3,000 emails/month, 100/day (Pro $20/month)',
    url: 'https://resend.com/pricing',
  },
  sentryFree: {
    usd: 0,
    what: 'Sentry Developer: 1 user, 5,000 errors/month (Team $29/month, shared)',
    url: 'https://sentry.io/pricing/',
  },
  openai: {
    usd: 0,
    what: 'OpenAI: no fixed fee; usage only, capped by the project hard spend limit',
    url: 'https://developers.openai.com/api/docs/pricing',
  },
});

/** @typedef {{ provider: string, name: string, usd: number, perInstance: boolean, note: string }} Resource */
/** The hub's variable for one spoke's secret. @param {string} instance */
const forwarderSecret = (instance) =>
  `FORWARDER_SECRET_${instance.toUpperCase().replaceAll('-', '_')}`;

/** @typedef {{ title: string, how: string, actions: string[], resources?: Resource[] }} Step */

const NAME = /^[a-z][a-z0-9-]{1,23}$/;

/**
 * @param {string[]} argv
 * @returns {{ command: string, instance: string, env: 'production' | 'staging', dryRun: boolean, webDomain: string, apiDomain: string }}
 */
export function parseArgs(argv) {
  const [command = '', ...rest] = argv;
  /** @type {Record<string, string | true>} */
  const flags = {};
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i] ?? '';
    if (arg === '--') continue;
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument ${arg}`);
    const key = arg.slice(2);
    const next = rest[i + 1];
    if (next !== undefined && !next.startsWith('--')) {
      flags[key] = next;
      i += 1;
    } else {
      flags[key] = true;
    }
  }
  if (command !== 'new' && command !== 'delete')
    throw new Error('The command is "new" or "delete".');
  const instance = typeof flags.instance === 'string' ? flags.instance : '';
  if (!NAME.test(instance)) {
    throw new Error(
      '--instance: 2-24 lower-case letters, digits or hyphens, starting with a letter (e.g. acme).',
    );
  }
  const env = flags.env;
  if (env !== 'production' && env !== 'staging') throw new Error('--env is production or staging.');
  const webDomain =
    typeof flags['web-domain'] === 'string' ? flags['web-domain'] : `<web host of ${instance}>`;
  const apiDomain =
    typeof flags['api-domain'] === 'string'
      ? flags['api-domain']
      : `marketing-os-${instance}-${env}-api.onrender.com`;
  return { command, instance, env, dryRun: flags['dry-run'] === true, webDomain, apiDomain };
}

/**
 * Every step of a new instance, in order.
 * @param {{ instance: string, env: 'production' | 'staging', webDomain: string, apiDomain: string }} o
 * @returns {Step[]}
 */
export function newInstanceSteps({ instance, env, webDomain, apiDomain }) {
  const prod = env === 'production';
  const prefix = `marketing-os-${instance}-${env}`;
  const bucket = (/** @type {string} */ kind) => `${instance}-${env}-${kind}`;
  const WEB = `https://${webDomain}`;
  const API = `https://${apiDomain}`;
  return [
    {
      title: 'Database: Supabase project (Singapore)',
      how: 'Supabase dashboard (manual; staging runbook step 1)',
      actions: [
        `New project "${prefix}" in Southeast Asia (Singapore), ${prod ? 'Pro plan, then Add-ons → Point in Time Recovery (7 days)' : 'Free plan'}.`,
        'Settings → Data API: off. Database → Extensions: enable "vector" in schema "extensions" before the first deploy.',
        'Settings → Database: enforce SSL; check the CA fingerprint (infra/certs/README.md).',
        'Build DATABASE_URL (transaction pooler 6543, sslmode=verify-full&sslrootcert=infra/certs/supabase-root-2021-ca.crt) and DIRECT_URL (session pooler 5432, sslmode=require).',
      ],
      resources: prod
        ? [
            {
              provider: 'Supabase',
              name: `${prefix} (Pro + Micro compute)`,
              usd: PRICES.supabasePro.usd,
              perInstance: true,
              note: PRICES.supabasePro.what,
            },
            {
              provider: 'Supabase',
              name: `${prefix} PITR 7 days`,
              usd: PRICES.supabasePitr7.usd,
              perInstance: true,
              note: 'V1 plan: PITR required in production',
            },
          ]
        : [
            {
              provider: 'Supabase',
              name: prefix,
              usd: 0,
              perInstance: true,
              note: PRICES.supabaseFree.what,
            },
          ],
    },
    {
      title: 'Render Blueprint (Singapore): API, worker, Key Value',
      how: 'Repository file + Render dashboard (manual: New → Blueprint)',
      actions: [
        `Copy infra/render.yaml to infra/instances/${instance}-${env}.render.yaml: replace "marketing-os-staging" with "${prefix}" in every name, APP_ENV ${env}, region singapore, branch main, autoDeployTrigger checksPass.`,
        prod
          ? 'Key Value: plan 256mb (persistence on), maxmemoryPolicy noeviction. NEVER free in production.'
          : 'Key Value: plan free is allowed for a test or staging instance only (no persistence).',
        'Open a pull request with the file; after merge: Render dashboard → New → Blueprint → this repository → the file above.',
        'Migrations run by themselves on every deploy (preDeployCommand: prisma migrate deploy).',
      ],
      resources: [
        {
          provider: 'Render',
          name: `${prefix}-api (0.5c-512mb)`,
          usd: PRICES.renderService.usd,
          perInstance: true,
          note: PRICES.renderService.what,
        },
        {
          provider: 'Render',
          name: `${prefix}-worker (0.5c-512mb)`,
          usd: PRICES.renderService.usd,
          perInstance: true,
          note: 'workers cost the same as web services',
        },
        prod
          ? {
              provider: 'Render',
              name: `${prefix}-kv (256mb)`,
              usd: PRICES.renderKeyValuePaid.usd,
              perInstance: true,
              note: PRICES.renderKeyValuePaid.what,
            }
          : {
              provider: 'Render',
              name: `${prefix}-kv (free)`,
              usd: 0,
              perInstance: true,
              note: PRICES.renderKeyValueFree.what,
            },
        {
          provider: 'Render',
          name: 'Pro workspace (if more than one person deploys)',
          usd: PRICES.renderWorkspacePro.usd,
          perInstance: false,
          note: PRICES.renderWorkspacePro.what,
        },
      ],
    },
    {
      title: 'Vercel projects: web now, sites later (Week 4)',
      how: 'Vercel CLI or dashboard (manual)',
      actions: [
        `vercel project add ${prefix}-web   (root directory apps/web; Corepack on; staging runbook step 5)`,
        `Domain: ${webDomain}. Environment: NEXT_PUBLIC_API_URL=${API}, Clerk publishable key of this instance.`,
        `Later (Week 4, Dev B): vercel project add ${prefix}-sites for apps/sites.`,
      ],
      resources: [
        {
          provider: 'Vercel',
          name: `${prefix}-web`,
          usd: 0,
          perInstance: true,
          note: 'inside the team plan’s included usage',
        },
        {
          provider: 'Vercel',
          name: 'Pro team seat (per member)',
          usd: PRICES.vercelPro.usd,
          perInstance: false,
          note: PRICES.vercelPro.what,
        },
      ],
    },
    {
      title: 'New vault master key',
      how: 'Local command (prints once; nothing is stored in the repository)',
      actions: [
        'pnpm vault:keygen   → store the printed key in the password manager under this instance.',
        'Set VAULT_MASTER_KEYS=v1:<key> on the API and the worker (Render → Environment); VAULT_ACTIVE_KEY_VERSION=v1 is in the Blueprint.',
        'Never reuse a key from another instance or environment.',
      ],
    },
    {
      title: 'Secret environment values (API and worker)',
      how: 'Render dashboard → each service → Environment (manual; sync: false values)',
      actions: [
        'Every variable, and what happens without it: docs/ops/environment.md.',
        'DATABASE_URL, DIRECT_URL: from step 1, on both services.',
        `CORS_ORIGINS and WEB_APP_URL: ${WEB}.`,
        `OPENAI_API_KEY: OpenAI → new project "${prefix}" → API key. In the project: Limits → Spend → hard limit (agreed with Raja), alerts at 50 % and 80 %.`,
        'META_APP_ID, META_APP_SECRET, META_LOGIN_CONFIG_ID: the shared Meta app; all three or none (none = Meta routes answer 503).',
        `STORAGE_ENDPOINT (https://<account-id>.r2.cloudflarestorage.com), STORAGE_REGION=auto, STORAGE_ACCESS_KEY_ID, STORAGE_SECRET_ACCESS_KEY, STORAGE_PRIVATE_BUCKET=${bucket('files-private')}, STORAGE_PUBLIC_BUCKET=${bucket('media-public')}, STORAGE_TEMP_BUCKET=${bucket('files-temp')}, STORAGE_PUBLIC_BASE_URL: all or none (none = file routes answer 503).`,
        'CLERK_SECRET_KEY and the Clerk settings of this instance’s Clerk application (production instance for production).',
        'RESEND_API_KEY and EMAIL_FROM (production: GrowSpark’s verified domain).',
        prod ? 'SENTRY_DSN: required in production.' : 'SENTRY_DSN: optional.',
      ],
      resources: [
        {
          provider: 'OpenAI',
          name: `project ${prefix}`,
          usd: 0,
          perInstance: true,
          note: `${PRICES.openai.what}; budget = the hard limit`,
        },
        {
          provider: 'Clerk',
          name: `application ${prefix}`,
          usd: 0,
          perInstance: true,
          note: PRICES.clerkFree.what,
        },
        {
          provider: 'Resend',
          name: 'sending key',
          usd: 0,
          perInstance: false,
          note: PRICES.resendFree.what,
        },
        {
          provider: 'Sentry',
          name: 'DSN (one project, environment from APP_ENV)',
          usd: 0,
          perInstance: false,
          note: PRICES.sentryFree.what,
        },
      ],
    },
    {
      title: 'Migrations',
      how: 'Automatic on deploy (Render preDeployCommand)',
      actions: [
        'Deploy the API from the Blueprint; the deploy runs prisma migrate deploy first.',
        'Then, in the API service Shell: pnpm db:check-hosted   (TLS, vector, migrations, Data API roles).',
      ],
    },
    {
      title: 'Reference data: platform_settings, ai_model_defaults, ai_feature_tiers',
      how: 'Seeded by the migrations (no separate seed); verified by db:check-hosted',
      actions: [
        'pnpm db:check-hosted must print "OK reference data in platform_settings / ai_model_defaults / ai_feature_tiers".',
        'A per-instance change (support.email, AI models) is a reviewed migration, never a manual SQL edit.',
      ],
    },
    {
      title: 'Meta app callback addresses (shared Meta app)',
      how: 'Meta app dashboard (manual)',
      actions: [
        `Facebook Login for Business → Settings → Valid OAuth Redirect URIs: add ${WEB}/connections/meta/callback`,
        `Only for GrowSpark's own instance (the hub), once: Deauthorize callback URL ${API}/api/v1/connections/meta/deauthorize, Data Deletion Request URL ${API}/api/v1/connections/meta/data-deletion, Webhooks → Page → leadgen ${API}/api/v1/webhooks/meta. Meta keeps one of each per app; never point them at a client.`,
      ],
    },
    {
      title: 'Forwarder: tell the hub about this instance (day 22, D23)',
      how: 'Render dashboard, this instance and GrowSpark’s own (manual)',
      actions: [
        `A new secret, kept in the password manager:   node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`,
        `This instance, API and worker: FORWARDER_MODE=spoke, FORWARDER_NAME=${instance}, FORWARDER_HUB_URL=https://<GrowSpark's API address>, FORWARDER_SECRET=<the secret>.`,
        `GrowSpark's instance (hub), API and worker: add ${instance}|${API}|${forwarderSecret(instance)} to FORWARDER_SPOKES and set ${forwarderSecret(instance)}=<the same secret>.`,
        'Check: this instance’s worker log says "pages told to the hub" within 15 minutes (details: infra/new-instance.md, step 10).',
        'Skip this step for GrowSpark’s own instance and for an instance with its own Meta app.',
      ],
    },
    {
      title: 'R2 buckets and lifecycle rules',
      how: 'Cloudflare dashboard, or wrangler (check `npx wrangler r2 bucket --help` for the installed version first)',
      actions: [
        ...['files-private', 'media-public', 'files-temp'].map(
          (kind) => `npx wrangler r2 bucket create ${bucket(kind)} --location apac`,
        ),
        `CORS on all three: paste infra/r2-cors.json with ${WEB} added (dashboard → bucket → Settings → CORS policy).`,
        `Public access only on ${bucket('media-public')}: ${prod ? 'custom domain media.<platform-domain> (D21)' : 'r2.dev development URL (staging only)'}.`,
        ...TEMP_LIFECYCLE.map(
          (rule) =>
            `npx wrangler r2 bucket lifecycle add ${bucket('files-temp')} expire-${rule.prefix.replace('/', '')} ${rule.prefix} --expire-days ${String(rule.expireDays)}`,
        ),
        'No lifecycle rule on files-private or media-public.',
        'R2 → Manage API tokens → Object Read & Write on these three buckets only → STORAGE_ACCESS_KEY_ID / STORAGE_SECRET_ACCESS_KEY.',
      ],
      resources: [
        {
          provider: 'Cloudflare R2',
          name: `${bucket('files-private')}, ${bucket('media-public')}, ${bucket('files-temp')}`,
          usd: 0,
          perInstance: true,
          note: `10 GB-month free per account, then ${PRICES.r2StorageGb.what}; e.g. 50 GB ≈ $0.74/month at the 2027 price`,
        },
      ],
    },
    prod
      ? {
          title: 'Staging seed',
          how: 'Skipped: production never gets test data (the script refuses APP_ENV=production)',
          actions: ['Nothing to do.'],
        }
      : {
          title: 'Staging seed (Staging A / Staging B businesses)',
          how: 'API service Shell on Render',
          actions: [
            'Set STAGING_TEST_USERS (docs/staging-runbook.md), then: pnpm staging:seed -- --confirm staging',
            'It prints Business A (all roles) and Business B (other owner) IDs: send the API URL and Business A ID to Dev B.',
          ],
        },
    {
      title: 'First Owner',
      how: 'Clerk dashboard of this instance (manual)',
      actions: [
        prod
          ? 'Configure → Restrictions → Sign-up mode: Restricted (only invited people can sign up).'
          : 'Staging: sign-up stays as in the staging runbook.',
        "Users → Invite: the client's Owner email. They sign up, verify the email, and create their business in the app: the creator becomes its Owner (D2). Everyone else is invited by that Owner inside the app.",
      ],
    },
    {
      title: 'Smoke test',
      how: 'Commands + browser',
      actions: [
        `curl -s ${API}/api/v1/health   → 200`,
        `curl -s ${API}/api/v1/ready    → 200 with database, redis, storage up`,
        `Sign in at ${WEB}, create a business, see the onboarding chat; run a test AI suggestion; send an invitation email.`,
        'Render logs: no token, key or Bearer value anywhere (staging runbook step 8).',
      ],
    },
    {
      title: 'Record the instance',
      how: 'Team instance list (manual)',
      actions: [
        'URLs, Render / Supabase / Vercel / Clerk / OpenAI / R2 names, plans, owner, and the monthly total printed below (V1 plan 9.4 item 8).',
      ],
    },
  ];
}

/**
 * The delete checklist, so a test instance never keeps costing money.
 * @param {{ instance: string, env: 'production' | 'staging', webDomain: string, apiDomain: string }} o
 * @returns {Step[]}
 */
export function deleteInstanceSteps({ instance, env, webDomain, apiDomain }) {
  const prefix = `marketing-os-${instance}-${env}`;
  const bucket = (/** @type {string} */ kind) => `${instance}-${env}-${kind}`;
  return [
    {
      title: 'Before anything: is this the right instance, and is its data exported?',
      how: 'Manual',
      actions: [
        `Instance "${instance}", environment "${env}". Production: only with the client's written request and after the business export (D25).`,
      ],
    },
    {
      title: 'Render: delete the services (this stops the monthly charge)',
      how: 'Render dashboard (manual)',
      actions: [
        `Open each of ${prefix}-api, ${prefix}-worker, ${prefix}-kv → Settings → scroll to the end → Delete (type the name to confirm).`,
        `Blueprints → the ${instance}-${env} Blueprint → Delete; Environment Groups → ${prefix}-shared → Delete.`,
        `Remove infra/instances/${instance}-${env}.render.yaml in a pull request.`,
      ],
    },
    {
      title: 'Vercel: delete the project(s)',
      how: 'Vercel dashboard (manual)',
      actions: [
        `Project ${prefix}-web (and ${prefix}-sites if any) → Settings → General → Delete Project. Remove the domain ${webDomain}.`,
      ],
    },
    {
      title: 'Supabase: delete the project',
      how: 'Supabase dashboard (manual)',
      actions: [
        `Project ${prefix} → Project Settings → General → Delete project (PITR stops with it).`,
      ],
    },
    {
      title: 'Cloudflare R2: empty and delete the three buckets, delete the token',
      how: 'Cloudflare dashboard (manual)',
      actions: [
        `Buckets ${bucket('files-private')}, ${bucket('media-public')}, ${bucket('files-temp')}: a bucket must be empty to delete. In each: Settings → Object lifecycle rules → add "delete all objects after 1 day" (no prefix), wait a day, then Settings → Delete bucket.`,
        'R2 → Manage API tokens → delete this instance’s token. Remove the media custom domain if any.',
      ],
    },
    {
      title: 'OpenAI: revoke the key and archive the project',
      how: 'OpenAI dashboard (manual)',
      actions: [`Project ${prefix} → API keys → revoke; Settings → archive the project.`],
    },
    {
      title: 'Clerk, Meta, Resend, Sentry',
      how: 'Dashboards (manual)',
      actions: [
        `Clerk: delete the application of ${prefix}.`,
        `Meta app: remove https://${webDomain}/connections/meta/callback from Valid OAuth Redirect URIs (and the callback URLs if they point at https://${apiDomain}).`,
        `Forwarder: on GrowSpark's instance (API and worker) remove ${instance} from FORWARDER_SPOKES and delete ${forwarderSecret(instance)}.`,
        'Resend: revoke the instance’s key if it had its own. Sentry: delete its client key (DSN) if it had its own.',
      ],
    },
    {
      title: 'Vault key and records',
      how: 'Manual',
      actions: [
        'Password manager: mark the vault master key "retired" (keep it 30 days in case a restore is needed, then delete).',
        'Team instance list: mark deleted with the date.',
        'Next day: Render, Vercel, Supabase and Cloudflare billing pages show nothing running for this instance.',
      ],
    },
  ];
}

/** @param {Step[]} steps */
export function costSummary(steps) {
  const resources = steps.flatMap((step) => step.resources ?? []);
  const perInstance = resources.filter((r) => r.perInstance).reduce((sum, r) => sum + r.usd, 0);
  const shared = resources.filter((r) => !r.perInstance).reduce((sum, r) => sum + r.usd, 0);
  return { resources, perInstance, shared };
}

/** @param {ReturnType<typeof parseArgs>} options */
export function render(options) {
  /** @type {string[]} */
  const lines = [];
  const out = (/** @type {string} */ line = '') => lines.push(line);
  const steps =
    options.command === 'new' ? newInstanceSteps(options) : deleteInstanceSteps(options);
  out(
    `DRY RUN: ${options.command === 'new' ? 'new instance' : 'delete instance'} "${options.instance}" (${options.env}). Nothing is created, changed or deleted; no provider is called.`,
  );
  out();
  steps.forEach((step, index) => {
    out(`${String(index + 1).padStart(2)}. ${step.title}`);
    out(`    How: ${step.how}`);
    for (const action of step.actions) out(`    - ${action}`);
    for (const r of step.resources ?? []) {
      out(
        `    $ ${r.provider}: ${r.name}: ~$${r.usd.toFixed(2)}/month${r.perInstance ? '' : ' (shared by all instances)'} (${r.note})`,
      );
    }
    out();
  });
  if (options.command === 'new') {
    const { perInstance, shared } = costSummary(steps);
    out(
      `ESTIMATED monthly cost (USD, official pricing pages checked ${PRICES_CHECKED}; re-check before relying on it):`,
    );
    out(
      `  This instance:            ~$${perInstance.toFixed(2)} / month + OpenAI usage up to its hard limit + R2 above the free tier`,
    );
    out(
      `  Shared, paid once (team): ~$${shared.toFixed(2)} / month (Render Pro workspace, one Vercel Pro seat; optional)`,
    );
    out('  Prices: ' + [...new Set(Object.values(PRICES).map((p) => p.url))].join(', '));
  }
  return lines.join('\n');
}

// Run directly (not imported by a test). Case-insensitive: Windows drive letters differ in case.
const isMain =
  process.argv[1] !== undefined &&
  resolve(process.argv[1]).toLowerCase() === fileURLToPath(import.meta.url).toLowerCase();
if (isMain) {
  try {
    const options = parseArgs(process.argv.slice(2));
    if (!options.dryRun) {
      process.stderr.write(
        'Refused: only --dry-run exists. Render and R2 are not purchased, and this script never creates paid resources.\n' +
          'Follow infra/new-instance.md step by step, using the dry run as the checklist.\n',
      );
      process.exitCode = 2;
    } else {
      process.stdout.write(`${render(options)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
