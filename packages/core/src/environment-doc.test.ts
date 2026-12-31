/** docs/ops/environment.md lists every variable (Week 10): a new one cannot be forgotten on the day we go live. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = (path: string) =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const names = (text: string, pattern: RegExp) => [
  ...new Set([...text.matchAll(pattern)].map((match) => match[1] ?? '')),
];

describe('docs/ops/environment.md', () => {
  const doc = read('docs/ops/environment.md');
  const missing = (variables: string[]) => variables.filter((name) => !doc.includes(`\`${name}\``));

  it.each([
    ['.env.example', /^(?:# ?)?([A-Z][A-Z0-9_]+)=/gm],
    ['infra/render.yaml', /key: ([A-Z][A-Z0-9_]+)/g],
    // What the API and the worker read when they start.
    ['packages/core/src/config.ts', /^\s+([A-Z][A-Z0-9]*_[A-Z0-9_]+):/gm],
  ])('names every variable of %s', (path, pattern) => {
    const variables = names(read(path), pattern);
    expect(variables.length).toBeGreaterThan(15);
    expect(missing(variables)).toEqual([]);
  });
});
