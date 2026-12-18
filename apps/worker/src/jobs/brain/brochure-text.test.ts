import { describe, expect, it } from 'vitest';
import { docxEntries, docxFile, oleFile, pdfFile, zipFile } from '../../test/files.js';
import { BROCHURE_TYPES, DOCX_LIMITS, MAX_TEXT_CHARS, readBrochureText } from './brochure-text.js';

const text = (value: string) => new TextEncoder().encode(value);

describe('readBrochureText', () => {
  it('reads a PDF page by page', async () => {
    const result = await readBrochureText(
      pdfFile(['Sunrise Dental brochure', 'Cleaning from Rs 1500']),
      BROCHURE_TYPES.pdf,
    );
    expect(result).toEqual({
      ok: true,
      pages: [
        { title: 'Page 1', text: 'Sunrise Dental brochure' },
        { title: 'Page 2', text: 'Cleaning from Rs 1500' },
      ],
    });
  });

  it('refuses a password-protected PDF', async () => {
    expect(
      await readBrochureText(pdfFile(['secret'], { encrypted: true }), BROCHURE_TYPES.pdf),
    ).toEqual({ ok: false, reason: 'password_protected' });
  });

  it('says no_text for a PDF without text (a scan)', async () => {
    expect(await readBrochureText(pdfFile(['', '  ']), BROCHURE_TYPES.pdf)).toEqual({
      ok: false,
      reason: 'no_text',
    });
  });

  it('reads a DOCX', async () => {
    const result = await readBrochureText(
      docxFile(['Sunrise Dental', 'Gentle family dentistry in Chennai.']),
      BROCHURE_TYPES.docx,
    );
    expect(result).toEqual({
      ok: true,
      pages: [{ title: null, text: 'Sunrise Dental\n\nGentle family dentistry in Chennai.' }],
    });
  });

  it('reads UTF-8 text and drops control characters', async () => {
    const result = await readBrochureText(
      text('﻿Namaste \u0007Chennai  café\r\nline two'),
      BROCHURE_TYPES.text,
    );
    expect(result).toEqual({
      ok: true,
      pages: [{ title: null, text: 'Namaste Chennai café\nline two' }],
    });
  });

  it.each([
    ['a PDF declared as DOCX', () => pdfFile(['hello brochure']), BROCHURE_TYPES.docx],
    ['a DOCX declared as PDF', () => docxFile(['hello brochure']), BROCHURE_TYPES.pdf],
    ['a PDF renamed to .txt', () => pdfFile(['hello brochure']), BROCHURE_TYPES.text],
    ['a zip renamed to .txt', () => docxFile(['hello brochure']), BROCHURE_TYPES.text],
    ['text declared as PDF', () => text('hello brochure text'), BROCHURE_TYPES.pdf],
    ['an image', () => new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), BROCHURE_TYPES.pdf],
    [
      'text that is not UTF-8',
      () => new Uint8Array([0x68, 0x69, 0xff, 0xfe, 0x20]),
      BROCHURE_TYPES.text,
    ],
    ['text with NUL bytes', () => text('hello\u0000brochure text'), BROCHURE_TYPES.text],
    ['an undeclared type', () => text('hello brochure text'), 'image/png'],
    ['a corrupt PDF', () => text('%PDF-1.7 not really a pdf'), BROCHURE_TYPES.pdf],
  ])('refuses %s as wrong_type', async (_name, bytes, declared) => {
    expect(await readBrochureText(bytes(), declared)).toEqual({ ok: false, reason: 'wrong_type' });
  });

  it('says password_protected for an encrypted Office file declared as DOCX', async () => {
    expect(await readBrochureText(oleFile(), BROCHURE_TYPES.docx)).toEqual({
      ok: false,
      reason: 'password_protected',
    });
  });

  it('caps the stored text', async () => {
    const long = 'word '.repeat(MAX_TEXT_CHARS);
    const result = await readBrochureText(text(long), BROCHURE_TYPES.text);
    if (!result.ok) throw new Error('expected text');
    expect(result.pages.reduce((sum, page) => sum + page.text.length, 0)).toBe(MAX_TEXT_CHARS);
    expect(result.pages.length).toBe(MAX_TEXT_CHARS / 20_000);
  });
});

describe('DOCX zip checks', () => {
  const read = (bytes: Uint8Array) => readBrochureText(bytes, BROCHURE_TYPES.docx);
  const wrongType = { ok: false, reason: 'wrong_type' };

  it('refuses an entry that inflates beyond its declared size (zip bomb)', async () => {
    const entries = docxEntries(['hello brochure']);
    const bomb = {
      name: 'word/media/bomb.bin',
      data: new Uint8Array(5_000_000),
      declaredSize: 1_000,
    };
    expect(await read(zipFile([...entries, bomb]))).toEqual(wrongType);
  });

  it('refuses entries declared over the limits', async () => {
    const entries = docxEntries(['hello brochure']);
    const big = {
      name: 'word/media/big.bin',
      data: new Uint8Array(10),
      declaredSize: DOCX_LIMITS.maxEntryBytes + 1,
    };
    expect(await read(zipFile([...entries, big]))).toEqual(wrongType);
  });

  it('refuses too many entries', async () => {
    const many = Array.from({ length: DOCX_LIMITS.maxEntries + 1 }, (_, i) => ({
      name: `x/${String(i)}.xml`,
      data: 'x',
      method: 0 as const,
    }));
    expect(await read(zipFile([...docxEntries(['hello brochure']), ...many]))).toEqual(wrongType);
  });

  it('refuses a zip without word/document.xml', async () => {
    expect(await read(zipFile([{ name: 'hello.txt', data: 'hello brochure text' }]))).toEqual(
      wrongType,
    );
  });

  it('refuses a truncated zip', async () => {
    const full = docxFile(['hello brochure']);
    expect(await read(full.subarray(0, full.length - 30))).toEqual(wrongType);
  });
});
