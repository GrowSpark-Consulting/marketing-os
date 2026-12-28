import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BUSINESS_ROUTES } from '../routes/business-routes.js';
import { buildOpenApiDocument } from './document.js';
import { renderDocsPage } from './docs-page.js';
import { OPENAPI_FILE, serialiseOpenApi } from './file.js';

const document = buildOpenApiDocument();
const paths = document.paths as Record<string, Record<string, { operationId: string }>>;

describe('OpenAPI document', () => {
  it('is OpenAPI 3.1 and documents every business route of the registry', () => {
    expect(document.openapi).toBe('3.1.0');
    for (const route of BUSINESS_ROUTES) {
      const path = `/businesses/{businessId}${route.path.replace(/:(\w+)/g, '{$1}')}`;
      expect(paths[path]?.[route.method.toLowerCase()]?.operationId, path).toBe(route.operation);
    }
  });

  it('has unique operation IDs', () => {
    const ids = Object.values(paths).flatMap((item) =>
      Object.values(item).map((op) => op.operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it(`matches the committed ${OPENAPI_FILE} (run pnpm api:openapi after a contract change)`, () => {
    const file = fileURLToPath(new URL(`../../../../${OPENAPI_FILE}`, import.meta.url));
    expect(readFileSync(file, 'utf8').replace(/\r\n/g, '\n')).toBe(serialiseOpenApi(document));
  });

  it('no answer about ads has a field for where a file is stored (day 19)', () => {
    const ads = Object.entries(paths).filter(([path]) =>
      /\/(campaign-drafts|campaigns|lead-forms|leads|approvals)\b/.test(path),
    );
    expect(ads.length).toBeGreaterThan(10);
    for (const [path, item] of ads) {
      expect(JSON.stringify(item), path).not.toMatch(/storage_?(key|path|url|bucket)/i);
    }
  });

  it('renders a docs page with no script and escaped content', () => {
    const page = renderDocsPage(document);
    expect(page).not.toMatch(/<script/i);
    expect(page).toContain('/businesses/{businessId}/approvals/{approvalId}/approve');
    const evil = renderDocsPage({
      ...document,
      info: { title: '<script>x</script>', version: 'v1', description: 'd' },
    });
    expect(evil).not.toContain('<script>x');
  });
});
