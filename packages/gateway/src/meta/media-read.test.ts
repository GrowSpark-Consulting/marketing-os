/** Developer B's media table is read in one place only, so her getMediaForAds replaces one function. */
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';

it('only media-read.ts reads the media table', () => {
  const src = fileURLToPath(new URL('..', import.meta.url));
  const readers = readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .filter((file) => /\bmediaAsset\s*\./.test(readFileSync(`${src}/${file}`, 'utf8')))
    .map((file) => file.replaceAll('\\', '/'));
  expect(readers).toEqual(['meta/media-read.ts']);
});
