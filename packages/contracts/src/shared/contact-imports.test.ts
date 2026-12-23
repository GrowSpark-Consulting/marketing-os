import { describe, expect, it } from 'vitest';
import {
  CONTACT_IMPORT_MATCH_RULE_OPTIONS,
  CONTACT_IMPORT_MATCH_RULES,
  CONTACT_IMPORT_ROW_ISSUES,
  contactImportSchema,
  importSuggestionSchema,
  startContactImportRequestSchema,
} from './contact-imports.js';

const ID = '01950000-0000-7000-8000-000000000001';

/** An import as the Day 11 contract described it: Day 12 fields are additive and optional. */
const day11Import = {
  id: ID,
  fileName: 'leads.csv',
  sizeBytes: 100,
  status: 'uploading',
  failureReason: null,
  preview: null,
  mapping: null,
  consent: null,
  counts: null,
  hasErrorReport: false,
  createdAt: '2026-12-19T10:00:00.000Z',
  finishedAt: null,
};

describe('contact import contracts (day 12)', () => {
  it('still accepts the Day 11 shapes', () => {
    expect(contactImportSchema.safeParse(day11Import).success).toBe(true);
    expect(importSuggestionSchema.safeParse({ column: 0, field: 'phone' }).success).toBe(true);
    const start = startContactImportRequestSchema.parse({
      mapping: [{ column: 0, field: 'phone' }],
      consent: { whatsapp: { basis: 'unknown' }, email: { basis: 'unknown' } },
    });
    expect(start.matchRule).toBeUndefined();
  });

  it('accepts the Day 12 fields and refuses unknown values', () => {
    const started = {
      ...day11Import,
      matchRule: 'fill_empty',
      importTag: 'Import 19 Dec 2026',
      cancelRequested: false,
      progressPercent: 40,
    };
    expect(contactImportSchema.safeParse(started).success).toBe(true);
    expect(contactImportSchema.safeParse({ ...started, matchRule: 'merge' }).success).toBe(false);
    expect(contactImportSchema.safeParse({ ...started, progressPercent: 101 }).success).toBe(false);
    const suggestion = {
      column: 2,
      field: 'name',
      confidence: 'medium',
      reason: 'Looks like names',
      source: 'ai',
    };
    expect(importSuggestionSchema.safeParse(suggestion).success).toBe(true);
    expect(importSuggestionSchema.safeParse({ ...suggestion, confidence: 'sure' }).success).toBe(
      false,
    );
  });

  it('labels every match rule and explains every row issue in plain words', () => {
    for (const rule of CONTACT_IMPORT_MATCH_RULES) {
      expect(
        CONTACT_IMPORT_MATCH_RULE_OPTIONS.find((option) => option.value === rule)?.label,
      ).toBeTruthy();
    }
    for (const reason of Object.values(CONTACT_IMPORT_ROW_ISSUES)) expect(reason).toMatch(/^[A-Z]/);
  });
});
