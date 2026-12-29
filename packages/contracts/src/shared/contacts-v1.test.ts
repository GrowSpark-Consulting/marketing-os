/**
 * The contacts contract is version 1 (docs/api/contacts-v1.md): from now on it only grows. This test compares every
 * contacts schema with the frozen copy (contacts-v1.frozen.json).
 *
 * - Something was only added (an optional field, an enum value): `pnpm --filter @marketing-os/contracts exec vitest run
 *   contacts-v1 -u` freezes it, in the same pull request. New enum values are announced to Developer B first.
 * - Something was removed, renamed or made stricter: `-u` does not help. That is a v2, with notice.
 */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as channels from './contact-channels.js';
import * as imports from './contact-imports.js';
import * as rights from './contact-rights.js';
import * as touches from './contact-touches.js';
import * as contacts from './contacts.js';
import * as events from './events.js';
import * as segments from './segments.js';
import * as websiteLeads from './website-leads.js';

type Json = Record<string, unknown>;
type Side = 'sent' | 'received';

const { leadReceivedEventSchema } = events;
const modules = {
  ...contacts,
  ...touches,
  ...channels,
  ...rights,
  ...segments,
  ...imports,
  ...websiteLeads,
  leadReceivedEventSchema,
};
/** What callers send us; everything else is what they receive. */
const sent = (name: string) =>
  /request|query|filters|submission|channelContact|segmentRules|phoneInput/i.test(name);

/** Without what says nothing new: a known format's long pattern, and the texts for people. */
const plain = (schema: object): Json =>
  JSON.parse(
    JSON.stringify(schema, (key, value: unknown) => {
      if (key === 'description' || key === '$schema') return undefined;
      if (typeof value !== 'object' || value === null || !('format' in value)) return value;
      return { ...value, pattern: undefined };
    }),
  ) as Json;

const exported: [string, unknown][] = Object.entries(modules);
const current: Record<string, Json> = Object.fromEntries(
  exported
    .flatMap(([name, schema]) => (schema instanceof z.ZodType ? [{ name, schema }] : []))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .map(({ name, schema }) => [
      name,
      plain(
        z.toJSONSchema(schema, { io: sent(name) ? 'input' : 'output', unrepresentable: 'any' }),
      ),
    ]),
);

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** What a caller of `before` could not live with in `after`. */
function broken(before: unknown, after: unknown, side: Side, at: string): string[] {
  if (!isObject(before) || !isObject(after)) {
    return same(before, after) ? [] : [`${at}: changed`];
  }
  const problems: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const [was, is] = [before[key], after[key]];
    const here = `${at}.${key}`;
    if (key === 'enum') {
      for (const value of list(was)) {
        if (!list(is).includes(value)) problems.push(`${here}: ${String(value)} is gone`);
      }
    } else if (key === 'required') {
      // Received: what was always there still is. Sent: nothing new is demanded.
      const [must, have] = side === 'received' ? [was, is] : [is, was];
      for (const name of list(must)) {
        if (!list(have).includes(name)) {
          problems.push(
            `${here}: ${String(name)} is ${side === 'received' ? 'not always there' : 'demanded'}`,
          );
        }
      }
    } else if (key === 'properties' || key === '$defs') {
      for (const [name, value] of Object.entries(isObject(was) ? was : {})) {
        const next = isObject(is) ? is[name] : undefined;
        if (next === undefined) problems.push(`${here}.${name}: is gone`);
        else problems.push(...broken(value, next, side, `${here}.${name}`));
      }
    } else if (key === 'anyOf' || key === 'oneOf') {
      list(was).forEach((option, i) => {
        // The same place, or anywhere: an option may be added in between.
        const options = [list(is)[i], ...list(is)].filter((next) => next !== undefined);
        const tries = options.map((next) => broken(option, next, side, `${here}[${String(i)}]`));
        if (!tries.some((found) => found.length === 0)) {
          problems.push(...(tries[0] ?? [`${here}[${String(i)}]: is gone`]));
        }
      });
    } else if (isObject(was) && isObject(is)) {
      problems.push(...broken(was, is, side, here));
    } else if (!same(was, is)) {
      problems.push(`${here}: ${JSON.stringify(was)} became ${JSON.stringify(is)}`);
    }
  }
  return problems;
}

const file = fileURLToPath(new URL('./contacts-v1.frozen.json', import.meta.url));

describe('contacts contract, version 1', () => {
  it('only grows', async () => {
    const frozen = (
      existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {}
    ) as typeof current;
    const problems = Object.entries(frozen).flatMap(([name, schema]) =>
      current[name] === undefined
        ? [`${name}: is gone`]
        : broken(schema, current[name], sent(name) ? 'sent' : 'received', name),
    );
    expect(problems, 'A breaking change of contacts v1: see docs/api/contacts-v1.md').toEqual([]);
    // One line per schema.
    const lines = Object.entries(current).map(
      ([name, schema]) => `${JSON.stringify(name)}:${JSON.stringify(schema)}`,
    );
    const text = `{\n${lines.join(',\n')}\n}\n`;
    // Reached only when nothing broke, so -u can only add.
    await expect(text).toMatchFileSnapshot(file);
  });

  it('tells a breaking change from an addition', () => {
    const shape = (schema: z.ZodType) => z.toJSONSchema(schema);
    const compare = (a: z.ZodType, b: z.ZodType, side: Side) =>
      broken(shape(a), shape(b), side, 'x');
    const base = z.strictObject({ a: z.string(), kind: z.enum(['one']).nullable() });
    const more = base.extend({ b: z.string().optional(), kind: z.enum(['one', 'two']).nullable() });
    for (const side of ['sent', 'received'] as const) {
      expect(compare(base, base, side)).toEqual([]);
      expect(compare(base, more, side)).toEqual([]);
      expect(compare(more, base, side)).not.toEqual([]);
      expect(compare(base, base.extend({ a: z.number() }), side)).not.toEqual([]);
      expect(compare(base, base.extend({ kind: z.enum(['one']) }), side)).not.toEqual([]);
    }
    const demanded = base.extend({ b: z.string() });
    expect(compare(base, demanded, 'sent')).not.toEqual([]);
    expect(compare(base, demanded, 'received')).toEqual([]);
    const loose = base.partial({ a: true });
    expect(compare(base, loose, 'sent')).toEqual([]);
    expect(compare(base, loose, 'received')).not.toEqual([]);
  });
});
