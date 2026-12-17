import { describe, expect, it } from 'vitest';
import {
  initialMapping,
  mappingProblems,
  missingConsent,
  type ImportField,
  type ImportPreview,
} from './import-model';

// Test fixtures only (UI types); the real shapes come from Developer A's import contract.
const FIELDS: ImportField[] = [
  { id: 'name', label: 'Name' },
  { id: 'phone', label: 'Phone', identifies: true },
  { id: 'email', label: 'Email', identifies: true },
  { id: 'city', label: 'City' },
];

const PREVIEW: ImportPreview = {
  fileName: 'leads.csv',
  columns: [
    { index: 0, header: 'Full name' },
    { index: 1, header: 'Mobile' },
    { index: 2, header: 'Source' },
  ],
  rows: [['Asha', '98400 00000', 'Expo']],
  totalRows: 1,
  suggestedMapping: { 0: 'name', 1: 'phone', 2: 'campaign' },
};

describe('initialMapping', () => {
  it("starts from the server's suggestion and drops fields the form does not know", () => {
    expect(initialMapping(PREVIEW, FIELDS)).toEqual({ 0: 'name', 1: 'phone', 2: null });
  });
});

describe('mappingProblems', () => {
  it('needs a phone or email column', () => {
    const problems = mappingProblems({ 0: 'name', 1: null }, FIELDS);
    expect(problems).toEqual([
      {
        kind: 'noIdentity',
        message: 'Choose a phone or email column, so each row can become a contact.',
      },
    ]);
  });

  it('refuses one field for two columns and names the columns', () => {
    const problems = mappingProblems({ 0: 'phone', 1: 'phone', 2: null }, FIELDS);
    expect(problems).toEqual([
      {
        kind: 'duplicateField',
        columns: [0, 1],
        message: 'Phone is chosen for more than one column. Pick it once.',
      },
    ]);
  });

  it('accepts a mapping with an email column only', () => {
    expect(mappingProblems({ 0: 'email', 1: 'city' }, FIELDS)).toEqual([]);
  });
});

describe('missingConsent', () => {
  it('lists the channels without an explicit choice', () => {
    expect(missingConsent(['whatsapp', 'email'], { email: 'none' })).toEqual(['whatsapp']);
    expect(missingConsent(['whatsapp', 'email'], { whatsapp: 'a', email: 'b' })).toEqual([]);
  });
});
