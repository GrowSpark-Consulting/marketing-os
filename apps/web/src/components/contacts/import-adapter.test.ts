import type { ContactImport } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import {
  IMPORT_CONSENT_BASES,
  exportFilterSummary,
  toExportFilters,
  toImportFields,
  toImportRun,
  toPreviewState,
  toStartImportBody,
} from './import-adapter';

const BASE: ContactImport = {
  id: '01900000-0000-7000-8000-000000000001',
  fileName: 'patients.csv',
  sizeBytes: 1200,
  status: 'preview_ready',
  failureReason: null,
  preview: {
    sheetName: null,
    columns: [
      { index: 0, header: 'Full name' },
      { index: 1, header: 'Mobile' },
      { index: 2, header: 'Labels' },
    ],
    rows: [['Rahul', '9840012345', 'VIP']],
    totalRows: 1,
    fields: [
      { id: 'name', label: 'Name', identifies: false, note: null },
      { id: 'phone', label: 'Phone', identifies: true, note: null },
      { id: 'tags', label: 'Tags', identifies: false, note: 'comma-separated' },
    ],
    suggestedMapping: [
      { column: 0, field: 'name' },
      { column: 1, field: 'phone' },
      { column: 2, field: null },
    ],
  },
  mapping: null,
  consent: null,
  counts: null,
  hasErrorReport: false,
  createdAt: '2026-12-18T09:00:00.000Z',
  finishedAt: null,
};

describe('import adapter', () => {
  it('maps the preview and fields for the wizard', () => {
    const state = toPreviewState(BASE);
    expect(state.status).toBe('ready');
    if (state.status !== 'ready') return;
    expect(state.preview.suggestedMapping).toEqual({ 0: 'name', 1: 'phone', 2: null });
    expect(toImportFields(BASE).map((f) => f.label)).toEqual([
      'Name',
      'Phone',
      'Tags (comma-separated)',
    ]);
    expect(toPreviewState({ ...BASE, status: 'reading', preview: null })).toEqual({
      status: 'reading',
      fileName: 'patients.csv',
    });
    expect(
      toPreviewState({ ...BASE, status: 'failed', failureReason: 'password_protected' }),
    ).toEqual({
      status: 'failed',
      message: 'The file is protected with a password. Remove the password and try again.',
    });
  });

  it('builds the start body: every column once, offered fields only, note for consented', () => {
    const body = toStartImportBody(
      BASE,
      { 0: 'name', 1: 'phone', 2: 'not-a-field' },
      { whatsapp: 'consented', email: 'not_consented' },
      { whatsapp: '  Paper form, 2026  ', email: 'ignored' },
    );
    expect(body).toEqual({
      mapping: [
        { column: 0, field: 'name' },
        { column: 1, field: 'phone' },
        { column: 2, field: null },
      ],
      consent: {
        whatsapp: { basis: 'consented', note: 'Paper form, 2026' },
        email: { basis: 'not_consented' },
      },
    });
    // The wording comes from the contract; only `consented` allows messages and needs a note.
    expect(IMPORT_CONSENT_BASES.map((b) => [b.id, b.noConsent, b.needsNote])).toEqual([
      ['consented', false, true],
      ['not_consented', true, false],
      ['unknown', true, false],
    ]);
  });

  it('reports progress and the result from the server counts only', () => {
    const counts = {
      totalRows: 6,
      processedRows: 3,
      created: 2,
      updated: 1,
      duplicates: 0,
      failed: 0,
    };
    const started = { ...BASE, mapping: [{ column: 1, field: 'phone' as const }], counts };
    expect(toImportRun({ ...started, status: 'importing' })).toEqual({
      status: 'running',
      state: 'running',
      processedRows: 3,
    });
    expect(toImportRun({ ...started, status: 'completed' })).toMatchObject({
      status: 'completed',
      report: { totalRows: 6, created: 2, updated: 1, failed: 0, duplicates: 0 },
    });
    expect(toImportRun({ ...started, status: 'cancelled' })).toEqual({
      status: 'failed',
      message: 'The import was stopped after 3 rows. Contacts already imported are kept.',
    });
    // Before start, the run is idle and the preview applies.
    expect(toImportRun(BASE)).toEqual({ status: 'idle' });
    expect(toPreviewState({ ...started, status: 'importing' })).toEqual({ status: 'none' });
  });

  it('builds export filters; Leads narrows to open leads and never sends an empty list', () => {
    const query = { q: 'ra', tag: ['t1'], leadStatus: [] as const, cursor: 'x', limit: 25 };
    expect(toExportFilters(query, 'contacts')).toEqual({ q: 'ra', tag: ['t1'] });
    expect(toExportFilters(query, 'leads')).toEqual({
      q: 'ra',
      tag: ['t1'],
      leadStatus: ['new', 'contacted'],
    });
    expect(toExportFilters({ leadStatus: ['contacted', 'customer'] }, 'leads')).toEqual({
      leadStatus: ['contacted'],
    });
    expect(toExportFilters({ leadStatus: ['customer'] }, 'leads')).toBeNull();
    expect(exportFilterSummary({})).toBeNull();
    expect(exportFilterSummary({ q: 'ra', tag: ['t1'] })).toBe('2 filters applied');
  });
});
