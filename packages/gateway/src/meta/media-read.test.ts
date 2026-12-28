/** Developer B's media library is asked through her getMediaForAds, in one place; her tables are never read. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

const src = fileURLToPath(new URL('..', import.meta.url));
const filesWith = (pattern: RegExp) =>
  readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .filter((file) => pattern.test(readFileSync(`${src}/${file}`, 'utf8')))
    .map((file) => file.replaceAll('\\', '/'));

it('no file reads the media tables', () => {
  expect(filesWith(/\bmedia(?:Asset|Folder)s?\s*\./)).toEqual([]);
});
it('only media-read.ts asks the media library', () => {
  expect(filesWith(/@marketing-os\/media\b/)).toEqual(['meta/media-read.ts']);
});
