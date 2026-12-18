import { BROCHURE_FILE_TYPES, CONTACT_IMPORT_FILE_TYPES } from '@marketing-os/contracts';
import { describe, expect, it } from 'vitest';
import { declaredContentType, largestAllowed, uploadFormats } from './file-types';

describe('file types from the contract', () => {
  it('offers each extension once per content type, labelled by extension', () => {
    expect(uploadFormats(BROCHURE_FILE_TYPES).map((f) => f.label)).toEqual(['PDF', 'DOCX', 'TXT']);
    expect(largestAllowed(BROCHURE_FILE_TYPES)).toBe(10 * 1024 * 1024);
  });

  it("declares the browser's type when it is accepted, else the rule's type", () => {
    // Windows declares CSV files as Excel; the contract accepts that for .csv.
    expect(
      declaredContentType(
        { name: 'leads.csv', type: 'application/vnd.ms-excel' },
        CONTACT_IMPORT_FILE_TYPES,
      ),
    ).toBe('application/vnd.ms-excel');
    expect(declaredContentType({ name: 'leads.CSV', type: '' }, CONTACT_IMPORT_FILE_TYPES)).toBe(
      'text/csv',
    );
    expect(declaredContentType({ name: 'menu.pdf', type: 'text/plain' }, BROCHURE_FILE_TYPES)).toBe(
      'application/pdf',
    );
    expect(
      declaredContentType({ name: 'old.xls', type: '' }, CONTACT_IMPORT_FILE_TYPES),
    ).toBeNull();
  });
});
