/**
 * Schema guard and import guard (Week 1 plan day 2; CLAUDE.md rules 2 and 3). Both fail CI.
 *
 * Schema guard: every model in prisma/schema/*.prisma is business-owned (businessId UUID column,
 * NOT NULL, foreign key to businesses, first column of every index and unique constraint), or is
 * listed in docs/global-tables.md, or is the tenant root Business. Every model follows the base
 * columns (UUID v7 id, timestamptz created_at / updated_at). Every foreign key states onDelete
 * (D11). A business-owned model that references another business-owned model does so through a
 * composite foreign key (business_id, parent_id) to the parent's unique (business_id, id) (D12);
 * the check is also run on a passing and a failing fixture (src/schema-guard-fixtures/).
 *
 * Import guard: outside packages/db, no file imports Prisma, node-postgres, the generated client or
 * calls raw SQL. ESLint enforces this too (eslint/database-guard.js); this scan also covers
 * apps/web and apps/sites, which Developer B lints with the Next.js config.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compositeForeignKeyViolations,
  isBusinessOwned,
  parseSchema,
  TENANT_ROOT,
  type SchemaFile,
} from './schema-guard.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const schemaDir = join(repoRoot, 'packages/db/prisma/schema');
const fixtureDir = fileURLToPath(new URL('./schema-guard-fixtures/', import.meta.url));

interface GuardLists {
  VAULT_STORE_MODULE: string;
  OUTBOX_RELAY_MODULE: string;
  MAINTENANCE_MODULE: string;
  META_CALLBACKS_MODULE: string;
  META_WEBHOOKS_MODULE: string;
  META_FORWARDER_MODULE: string;
  SITE_HOSTS_MODULE: string;
  TASK_RECOVERY_MODULE: string;
  TESTING_MODULE: string;
  ALLOWED_SUBPATH_IMPORTERS: Record<string, string[]>;
  FORBIDDEN_MODULES: string[];
  RAW_SQL_METHODS: string[];
}

// ---- Schema parsing ------------------------------------------------------------------------------

function readSchemaFiles(dir: string, filter: (file: string) => boolean): SchemaFile[] {
  return readdirSync(dir)
    .filter(filter)
    .map((file) => ({ file, text: readFileSync(join(dir, file), 'utf8') }));
}

function globalTables(): Set<string> {
  const text = readFileSync(join(repoRoot, 'docs/global-tables.md'), 'utf8');
  return new Set([...text.matchAll(/^\|\s*`([a-z0-9_]+)`\s*\|/gm)].map((m) => m[1] ?? ''));
}

const models = parseSchema(readSchemaFiles(schemaDir, (f) => f.endsWith('.prisma')));
const globals = globalTables();

describe('schema guard', () => {
  it('finds the schema files and the global-tables list', () => {
    expect(models.map((m) => m.name)).toEqual(
      expect.arrayContaining(['Business', 'BusinessSetting', 'FeatureFlag', 'PlatformSetting']),
    );
    expect(globals).toEqual(
      new Set([
        'users',
        'platform_settings',
        'ai_model_defaults',
        'ai_feature_tiers',
        'user_idempotency_keys',
        'meta_data_deletions',
        'forwarder_pages',
        'forwarder_deliveries',
        'forwarder_nonces',
        'business_deletions',
        'domain_claims',
        'action_policies',
      ]),
    );
  });

  it('only a-*.prisma and b-*.prisma schema files exist', () => {
    for (const file of readdirSync(schemaDir).filter((f) => f.endsWith('.prisma'))) {
      expect(file, file).toMatch(/^[ab]-[a-z0-9-]+\.prisma$/);
    }
  });

  it.each(models.map((m) => [m.name, m] as const))(
    '%s has businessId, is a listed global table, or is the tenant root',
    (_name, model) => {
      const ok = isBusinessOwned(model) || globals.has(model.table) || model.name === TENANT_ROOT;
      expect(
        ok,
        `${model.name} (${model.file}, table ${model.table}) has no businessId and is not listed in docs/global-tables.md`,
      ).toBe(true);
    },
  );

  it.each(models.map((m) => [m.name, m] as const))(
    '%s: global tables have no businessId',
    (_n, model) => {
      // The one exception (D38): unique across businesses, yet every row has its business and is erased with it.
      if (globals.has(model.table)) {
        expect(isBusinessOwned(model)).toBe(model.table === 'domain_claims');
      }
    },
  );

  it.each(models.map((m) => [m.name, m] as const))('%s has the base columns', (_name, model) => {
    const field = (name: string) => model.fieldLines.get(name)?.replace(/\s+/g, ' ') ?? '';
    expect(field('id'), `${model.name}.id`).toMatch(
      /^id String @id @default\(uuid\(7\)\) @db\.Uuid$/,
    );
    expect(field('createdAt'), `${model.name}.createdAt`).toMatch(
      /^createdAt DateTime @default\(now\(\)\) @map\("created_at"\) @db\.Timestamptz\(3\)$/,
    );
    expect(field('updatedAt'), `${model.name}.updatedAt`).toMatch(
      /^updatedAt DateTime @default\(now\(\)\) @updatedAt @map\("updated_at"\) @db\.Timestamptz\(3\)$/,
    );
    expect(
      model.blockAttributes.some((a) => a.startsWith('@@map(')),
      `${model.name} maps to a snake_case table`,
    ).toBe(true);
    expect(model.table).toMatch(/^[a-z][a-z0-9_]*$/);
  });

  const owned = models.filter(isBusinessOwned);

  it.each(owned.map((m) => [m.name, m] as const))(
    '%s: business_id is a NOT NULL UUID with a foreign key to businesses',
    (_name, model) => {
      const businessId = model.fieldLines.get('businessId')?.replace(/\s+/g, ' ') ?? '';
      expect(businessId).toMatch(/^businessId String @map\("business_id"\) @db\.Uuid$/);
      const relation = [...model.fieldLines.values()].find((line) =>
        /^\w+\s+Business\s+@relation\(/.test(line),
      );
      expect(relation, `${model.name} needs a relation to Business`).toBeDefined();
      expect(relation).toMatch(/fields:\s*\[businessId\],\s*references:\s*\[id\]/);
      // The delete rule is chosen per table, never left to the default (D11).
      expect(relation, `${model.name}: state onDelete explicitly (D11)`).toMatch(/onDelete:\s*\w+/);
    },
  );

  it.each(owned.map((m) => [m.name, m] as const))(
    '%s: business_id is the first column of every index and unique constraint',
    (_name, model) => {
      for (const attribute of model.blockAttributes) {
        const columns = /^@@(?:index|unique|id)\(\s*(?:fields:\s*)?\[([^\]]*)\]/.exec(
          attribute,
        )?.[1];
        if (columns === undefined) continue;
        // A column may carry an operator class, e.g. businessId(ops: raw("uuid_ops")) (day 11).
        const first = columns.split(',')[0]?.trim().replace(/\(.*$/, '');
        expect(first, `${model.name}: ${attribute}`).toBe('businessId');
      }
      // A single-column @unique would be unique across all businesses.
      for (const [field, line] of model.fieldLines) {
        if (field !== 'id') expect(line, `${model.name}.${field}`).not.toMatch(/@unique\b/);
      }
    },
  );

  it.each(models.map((m) => [m.name, m] as const))(
    '%s: every foreign key states onDelete explicitly (D11)',
    (_name, model) => {
      for (const relation of model.relations) {
        expect(relation.onDelete, `${model.name}.${relation.field}`).toBeDefined();
      }
    },
  );

  it('a business table that references another business table uses a composite foreign key (D12)', () => {
    expect(compositeForeignKeyViolations(models)).toEqual([]);
  });
});

describe('schema guard: composite foreign keys (D12) on fixtures', () => {
  const fixture = (file: string) => parseSchema(readSchemaFiles(fixtureDir, (f) => f === file));

  it('parses the relations of the passing fixture', () => {
    const relations = fixture('pass.prisma').flatMap((m) =>
      m.relations.map((r) => `${m.name}.${r.field} -> ${r.target}`),
    );
    expect(relations).toEqual([
      'Campaign.business -> Business',
      'Campaign.parent -> Campaign',
      'AdSet.business -> Business',
      'AdSet.campaign -> Campaign',
      'Note.business -> Business',
      'Note.campaign -> Campaign',
      'Note.author -> User',
    ]);
  });

  it('accepts composite keys: required, optional, self-relation; plain keys to the root and to global tables', () => {
    expect(compositeForeignKeyViolations(fixture('pass.prisma'))).toEqual([]);
  });

  it('reports every broken form in the failing fixture', () => {
    expect(compositeForeignKeyViolations(fixture('fail.prisma'))).toEqual([
      'PlainKey.campaign -> Campaign: fields must be [businessId, <parentId>], got [campaignId] (D12)',
      'PlainReference.campaign -> Campaign: references must be [businessId, id], got [id] (D12)',
      'WrongOrder.campaign -> Campaign: fields must be [businessId, <parentId>], got [campaignId, businessId] (D12)',
      'SetsNull.campaign -> Campaign: onDelete SetNull would also change business_id; use Restrict or Cascade (D12)',
      'NoDeleteRule.campaign -> Campaign: state onDelete explicitly (D11)',
      'MissingParentUnique.audience -> Audience: Audience needs @@unique([businessId, id]) (D12)',
    ]);
  });
});

// ---- Import guard --------------------------------------------------------------------------------

const SKIP_DIRS = new Set(['node_modules', 'dist', '.next', '.turbo', 'coverage', 'generated']);
const SOURCE_FILE = /\.(?:[cm]?[jt]s|tsx|jsx)$/;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...sourceFiles(path));
    else if (SOURCE_FILE.test(entry.name)) out.push(path);
  }
  return out;
}

describe('import guard', async () => {
  const guardUrl = new URL('../../../eslint/database-guard.js', import.meta.url).href;
  const guard = (await import(guardUrl)) as GuardLists;

  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const moduleAlternatives = guard.FORBIDDEN_MODULES.map(escape).join('|');
  const forbidden: [string, RegExp][] = [
    [
      'database module import',
      new RegExp(
        String.raw`(?:\bfrom|\bimport|\brequire)\s*\(?\s*['"](?:${moduleAlternatives})(?:/[^'"]*)?['"]`,
      ),
    ],
    ['generated Prisma client import', /['"][^'"]*generated\/prisma[^'"]*['"]/],
    ['deep import into @marketing-os/db', /['"]@marketing-os\/db\/[^'"]*['"]/],
    ['relative import into packages/db', /['"][^'"]*packages\/db\/[^'"]*['"]/],
    ['raw SQL', new RegExp(String.raw`\.(?:${guard.RAW_SQL_METHODS.map(escape).join('|')})\b`)],
  ];

  /**
   * Narrow subpaths of packages/db with a fixed list of importers: the vault store (D13,
   * packages/vault only) and the outbox relay store (day 5, apps/worker and packages/queue only).
   * In an allowed file the exact specifier is removed before scanning; any other deep import fails.
   */
  const relativePath = (file: string) => relative(repoRoot, file).replace(/\\/g, '/');
  const subpathSource = (module: string) => `(['"])${escape(module)}\\1`;
  const withoutAllowedSubpathImports = (file: string, text: string): string => {
    // The clean-up of what tests create runs in every package's tests, by path: nothing of it can be imported.
    let out = /(?:^|\/)vitest\.config\.ts$/.test(relativePath(file))
      ? text.replace(
          /'(?:\.\.\/)+(?:packages\/)?db\/src\/test-cleanup\/(?:setup-file|global-setup)\.ts'/g,
          "''",
        )
      : text;
    for (const [module, folders] of Object.entries(guard.ALLOWED_SUBPATH_IMPORTERS)) {
      if (folders.some((folder) => relativePath(file).startsWith(folder))) {
        out = out.replace(new RegExp(subpathSource(module), 'g'), "''");
      }
    }
    return out;
  };

  it.each([
    ['the vault store (D13)', 'VAULT_STORE_MODULE', ['packages/vault/']],
    ['the outbox relay store (day 5)', 'OUTBOX_RELAY_MODULE', ['apps/worker/', 'packages/queue/']],
    ['the maintenance store (day 11)', 'MAINTENANCE_MODULE', ['apps/worker/']],
    ['the Meta callback store (day 13)', 'META_CALLBACKS_MODULE', ['apps/api/', 'apps/worker/']],
    ['the Meta lead-webhook store (day 16)', 'META_WEBHOOKS_MODULE', ['apps/api/', 'apps/worker/']],
    ['the forwarder store (day 22)', 'META_FORWARDER_MODULE', ['apps/api/', 'apps/worker/']],
    ['the host name lookup (week 6)', 'SITE_HOSTS_MODULE', ['apps/api/', 'apps/worker/']],
    ['the scheduled tasks to recover (D49)', 'TASK_RECOVERY_MODULE', ['apps/worker/']],
    [
      'the throwaway database for tests (week 5)',
      'TESTING_MODULE',
      [
        'packages/gateway/src/segments/segments.perf.integration.test.ts',
        'apps/worker/src/jobs/contacts/import-pipeline.integration.test.ts',
        'apps/api/src/routes/contacts.perf.integration.test.ts',
      ],
    ],
  ] as const)('only the allowed folders may import %s', (_what, key, folders) => {
    const module = guard[key];
    expect(guard.ALLOWED_SUBPATH_IMPORTERS[module]).toEqual(folders);
    const importPattern = new RegExp(subpathSource(module));
    const importers = files.filter((file) => importPattern.test(textOf(file))).map(relativePath);
    expect(importers.length).toBeGreaterThan(0);
    expect(importers.filter((file) => !folders.some((f) => file.startsWith(f)))).toEqual([]);
    expect(forbidden.some(([, p]) => p.test(`import { x } from '${module}';`))).toBe(true);
  });

  const files = ['apps', 'packages']
    .flatMap((top) => sourceFiles(join(repoRoot, top)))
    .filter((file) => !relative(repoRoot, file).replace(/\\/g, '/').startsWith('packages/db/'));

  // Read once: about a thousand files, and every case looks at all of them.
  const texts = new Map(files.map((file) => [file, readFileSync(file, 'utf8')]));
  const textOf = (file: string) => texts.get(file) ?? '';

  it('scans the API, the web apps and every package except packages/db', () => {
    const relativeFiles = files.map((f) => relative(repoRoot, f).replace(/\\/g, '/'));
    expect(relativeFiles.some((f) => f.startsWith('apps/api/src/'))).toBe(true);
    expect(relativeFiles.some((f) => f.startsWith('packages/core/src/'))).toBe(true);
  });

  it('no file outside packages/db uses Prisma, node-postgres or raw SQL', () => {
    const violations: string[] = [];
    for (const file of files) {
      const text = withoutAllowedSubpathImports(file, textOf(file));
      for (const [what, pattern] of forbidden) {
        if (pattern.test(text)) violations.push(`${relative(repoRoot, file)}: ${what}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it('the patterns catch the forbidden forms', () => {
    const samples = [
      "import { PrismaClient } from '@prisma/client';",
      "import pg from 'pg';",
      "const { Pool } = require('pg');",
      "await import('@prisma/adapter-pg');",
      "import { x } from '../../db/src/generated/prisma/client.js';",
      "import { y } from '@marketing-os/db/src/client.js';",
      "import { z } from '../../packages/db/src/raw.js';",
      'await db.$queryRaw`SELECT 1`;',
      "await db.$executeRawUnsafe('DELETE FROM x');",
    ];
    for (const sample of samples) {
      expect(
        forbidden.some(([, pattern]) => pattern.test(sample)),
        sample,
      ).toBe(true);
    }
    expect(
      forbidden.some(([, p]) => p.test("import { createDatabase } from '@marketing-os/db';")),
    ).toBe(false);
    expect(forbidden.some(([, p]) => p.test("import pino from 'pino';"))).toBe(false);
  });
});
