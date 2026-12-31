// @ts-check
/**
 * Import guard (CLAUDE.md rule 3; Week 1 plan day 2): only packages/db may talk to PostgreSQL.
 * Everywhere else, business data goes through the tenant client from the context (ctx.db).
 *
 * - No Prisma packages, no generated client, no node-postgres, no deep imports into @marketing-os/db.
 * - No raw-SQL methods ($queryRaw, $executeRaw and the Unsafe variants).
 *
 * The same lists drive packages/db/src/guards.test.ts, which also scans apps/web and apps/sites
 * (linted by Developer B's Next.js config, not by this one).
 *
 * Nine exceptions, each a narrow subpath of packages/db (also listed in CLAUDE.md rule 8 and D14;
 * packages/db/src/guards.test.ts checks every importer):
 * - D13: packages/vault may import `@marketing-os/db/vault-store`, the only code that reads the
 *   encrypted secret columns.
 * - Day 5: apps/worker and packages/queue may import `@marketing-os/db/outbox-relay`, the one
 *   documented place that reads across businesses (the outbox relay).
 * - Day 11: apps/worker alone may import `@marketing-os/db/maintenance`: the contact erase (deletes
 *   append-only consent proof and timeline rows of one contact) and the expired idempotency-key
 *   clean-up (deletes expired rows across businesses), and since day 33 deleting a whole
 *   business (D36; reads the IDs of deletions that stand still across businesses).
 * - Day 13: apps/api and apps/worker may import `@marketing-os/db/meta-callbacks`: Meta's
 *   deauthorise and data-deletion callbacks name a Meta user, not a business, so finding the
 *   affected connections reads `(business_id, id)` of Meta connections across businesses (D23).
 * - Day 16: apps/api and apps/worker may import `@marketing-os/db/meta-webhooks`: Meta's lead
 *   webhook names a Page, not a business, so finding the business reads `business_id` of Page rows
 *   across businesses, and the one-business-per-Page claim checks the other businesses (D23).
 * - Day 22: apps/api and apps/worker may import `@marketing-os/db/meta-forwarder`: the forwarder of the shared
 *   Meta app keeps which deployment has which Page and what is on its way there (three global tables), and
 *   reads the Meta IDs of the Pages linked on this deployment across businesses (D23).
 * - Week 6: apps/api and apps/worker may import `@marketing-os/db/site-hosts`: a visitor's request names a host, not
 *   a business, so finding the website reads the business and site ID of the live claim of that host (D38).
 * - Week 11: apps/worker alone may import `@marketing-os/db/task-recovery`: after Redis lost its jobs, the hourly pass
 *   reads the IDs of the scheduled tasks of every business to queue those whose job is gone (D49).
 * - Week 5: two large tests, by name, may import `@marketing-os/db/testing`: a throwaway database (local server only).
 * Nothing else may.
 */

/** Module specifiers that only packages/db may import (exact names and their subpaths). */
export const FORBIDDEN_MODULES = ['@prisma/client', '@prisma/adapter-pg', 'prisma', 'pg'];

/** Path patterns that only packages/db may import. */
export const FORBIDDEN_PATTERNS = [
  '**/generated/prisma',
  '**/generated/prisma/**',
  '@marketing-os/db/*',
  // Relative imports into the database package from another package.
  '**/packages/db/**',
  '**/db/src/**',
];

/** The vault store subpath and the only files allowed to import it (D13). */
export const VAULT_STORE_MODULE = '@marketing-os/db/vault-store';
export const VAULT_STORE_FILES = ['packages/vault/**'];

/** The outbox relay store subpath and the only files allowed to import it (day 5). */
export const OUTBOX_RELAY_MODULE = '@marketing-os/db/outbox-relay';
export const OUTBOX_RELAY_FILES = ['apps/worker/**', 'packages/queue/**'];

/** The maintenance store subpath and the only files allowed to import it (day 11). */
export const MAINTENANCE_MODULE = '@marketing-os/db/maintenance';
export const MAINTENANCE_FILES = ['apps/worker/**'];

/** The Meta callback store subpath and the only files allowed to import it (day 13). */
export const META_CALLBACKS_MODULE = '@marketing-os/db/meta-callbacks';
export const META_CALLBACKS_FILES = ['apps/api/**', 'apps/worker/**'];

/** The Meta lead-webhook store subpath and the only files allowed to import it (day 16). */
export const META_WEBHOOKS_MODULE = '@marketing-os/db/meta-webhooks';
export const META_WEBHOOKS_FILES = ['apps/api/**', 'apps/worker/**'];

/** The forwarder store subpath and the only files allowed to import it (day 22). */
export const META_FORWARDER_MODULE = '@marketing-os/db/meta-forwarder';
export const META_FORWARDER_FILES = ['apps/api/**', 'apps/worker/**'];

/** The host name lookup subpath and the only files allowed to import it (week 6). */
export const SITE_HOSTS_MODULE = '@marketing-os/db/site-hosts';
export const SITE_HOSTS_FILES = ['apps/api/**', 'apps/worker/**'];

/** The scheduled tasks whose job may be lost, and the only files allowed to import it (D49). */
export const TASK_RECOVERY_MODULE = '@marketing-os/db/task-recovery';
export const TASK_RECOVERY_FILES = ['apps/worker/**'];

/** The throwaway database for tests and the only files allowed to import it (week 5). */
export const TESTING_MODULE = '@marketing-os/db/testing';
export const TESTING_FILES = [
  'packages/gateway/src/segments/segments.perf.integration.test.ts',
  'apps/worker/src/jobs/contacts/import-pipeline.integration.test.ts',
  'apps/api/src/routes/contacts.perf.integration.test.ts',
];

/** Subpath → folders (repo-relative, with a trailing slash) allowed to import it. */
export const ALLOWED_SUBPATH_IMPORTERS = {
  [VAULT_STORE_MODULE]: ['packages/vault/'],
  [OUTBOX_RELAY_MODULE]: ['apps/worker/', 'packages/queue/'],
  [MAINTENANCE_MODULE]: ['apps/worker/'],
  [META_CALLBACKS_MODULE]: ['apps/api/', 'apps/worker/'],
  [META_WEBHOOKS_MODULE]: ['apps/api/', 'apps/worker/'],
  [META_FORWARDER_MODULE]: ['apps/api/', 'apps/worker/'],
  [SITE_HOSTS_MODULE]: ['apps/api/', 'apps/worker/'],
  [TASK_RECOVERY_MODULE]: ['apps/worker/'],
  [TESTING_MODULE]: TESTING_FILES,
};

/** Raw-SQL members that only packages/db may call. */
export const RAW_SQL_METHODS = ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe'];

const message =
  'Only packages/db may use Prisma, node-postgres or raw SQL (CLAUDE.md rule 3). ' +
  'Use the tenant-scoped client from the context (getContext().db).';

/**
 * @param {string[]} allowed gitignore-style negations added after the forbidden patterns
 * @returns {import('eslint').Linter.RulesRecord}
 */
function guardRules(allowed) {
  return {
    'no-restricted-imports': [
      'error',
      {
        paths: FORBIDDEN_MODULES.map((name) => ({ name, message })),
        patterns: [
          { group: FORBIDDEN_MODULES.map((name) => `${name}/*`), message },
          { group: [...FORBIDDEN_PATTERNS, ...allowed], message },
        ],
      },
    ],
    'no-restricted-syntax': restrictedSyntax,
  };
}

const restrictedSyntax = /** @type {import('eslint').Linter.RuleEntry} */ ([
  'error',
  ...RAW_SQL_METHODS.map((method) => ({
    selector: `MemberExpression[property.name='${method}']`,
    message,
  })),
  {
    // Dynamic import of a forbidden module, e.g. await import('@prisma/client').
    selector: `ImportExpression > Literal[value=/^(${FORBIDDEN_MODULES.map((m) =>
      m.replace(/[/@.-]/g, '\\$&'),
    ).join('|')})(\\/|$)/]`,
    message,
  },
]);

/** @type {import('eslint').Linter.RulesRecord} */
export const databaseGuardRules = guardRules([]);

/**
 * packages/vault: the same rules, plus the vault store subpath (D13).
 * @type {import('eslint').Linter.RulesRecord}
 */
export const vaultDatabaseGuardRules = guardRules([`!${VAULT_STORE_MODULE}`]);

/**
 * apps/worker and packages/queue: the same rules, plus the outbox relay subpath (day 5).
 * @type {import('eslint').Linter.RulesRecord}
 */
export const outboxRelayDatabaseGuardRules = guardRules([`!${OUTBOX_RELAY_MODULE}`]);

/**
 * apps/worker: the outbox relay subpath and the maintenance subpath (day 11).
 * @type {import('eslint').Linter.RulesRecord}
 */
export const workerDatabaseGuardRules = guardRules([
  `!${OUTBOX_RELAY_MODULE}`,
  `!${MAINTENANCE_MODULE}`,
  `!${META_CALLBACKS_MODULE}`,
  `!${META_WEBHOOKS_MODULE}`,
  `!${META_FORWARDER_MODULE}`,
  `!${SITE_HOSTS_MODULE}`,
  `!${TASK_RECOVERY_MODULE}`,
]);

/**
 * apps/api: the Meta callback store subpath (day 13), the Meta lead-webhook store (day 16), the forwarder
 * store (day 22) and the host name lookup (week 6).
 * @type {import('eslint').Linter.RulesRecord}
 */
export const apiDatabaseGuardRules = guardRules([
  `!${META_CALLBACKS_MODULE}`,
  `!${META_WEBHOOKS_MODULE}`,
  `!${META_FORWARDER_MODULE}`,
  `!${SITE_HOSTS_MODULE}`,
]);

/**
 * The large tests: the throwaway database (week 5).
 * @type {import('eslint').Linter.RulesRecord}
 */
export const testingDatabaseGuardRules = guardRules([`!${TESTING_MODULE}`]);
