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

/** Raw-SQL members that only packages/db may call. */
export const RAW_SQL_METHODS = ['$queryRaw', '$queryRawUnsafe', '$executeRaw', '$executeRawUnsafe'];

const message =
  'Only packages/db may use Prisma, node-postgres or raw SQL (CLAUDE.md rule 3). ' +
  'Use the tenant-scoped client from the context (getContext().db).';

/** @type {import('eslint').Linter.RulesRecord} */
export const databaseGuardRules = {
  'no-restricted-imports': [
    'error',
    {
      paths: FORBIDDEN_MODULES.map((name) => ({ name, message })),
      patterns: [
        { group: FORBIDDEN_MODULES.map((name) => `${name}/*`), message },
        { group: FORBIDDEN_PATTERNS, message },
      ],
    },
  ],
  'no-restricted-syntax': [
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
  ],
};
