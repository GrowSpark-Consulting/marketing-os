/**
 * Segments (Week 5; D35) against the real PostgreSQL: what every rule matches (also without a value), that rules can
 * neither reach another business nor become anything but values, the recipient resolver with consent, and the
 * snapshot an approval is about.
 */
import { randomUUID } from 'node:crypto';
import {
  segmentRulesSchema,
  type ConsentChannel,
  type SegmentRule,
  type SegmentRules,
} from '@marketing-os/contracts';
import { AppError, getContext } from '@marketing-os/core';
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createActionRegistry, defineAction } from '../actions.js';
import { createApprovals } from '../approvals.js';
import { contactConsent } from '../consent.js';
import { createGateway } from '../gateway.js';
import { AUTOPILOT_LIMITS_SETTING } from '../settings.js';
import {
  activityOf,
  asAi,
  asPerson,
  asSystemTest,
  createTestBusiness,
  testDatabase,
  type Person,
} from '../test/support.js';
import { segments, type RecipientBatch } from './audience.js';
import { createSegments } from './service.js';

const NOW = new Date('2026-12-28T06:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const database = testDatabase();
afterAll(() => database.close());

interface Seed {
  name: string;
  phone?: string | null;
  email?: string | null;
  city?: string | null;
  source?: 'manual' | 'import' | 'form' | 'ad_lead' | 'whatsapp';
  leadStatus?: 'new' | 'contacted' | 'customer' | 'lost';
  customerSince?: Date;
  createdAt?: Date;
  lastActivityAt?: Date;
  deletedAt?: Date;
  tags?: string[];
  custom?: Record<string, string | number>;
  consent?: Partial<Record<ConsentChannel, 'granted' | 'withdrawn'>>;
  touches?: { source: 'meta_lead_ad' | 'import' | 'website_form'; at: Date; campaignId?: string }[];
}

interface World {
  businessId: string;
  owner: Person;
  editor: Person;
  ids: Map<string, string>;
  add(seed: Seed): Promise<string>;
  run<T>(work: () => Promise<T>): Promise<T>;
}

let phone = 0;
async function world(label: string): Promise<World> {
  const business = await createTestBusiness(database, label);
  const { businessId } = business;
  const run = <T>(work: () => Promise<T>) => asSystemTest(database, businessId, work);
  const ids = new Map<string, string>();
  return {
    businessId,
    owner: business.owner,
    editor: await business.member('editor'),
    ids,
    run,
    add: (seed) =>
      run(async () => {
        const { db } = getContext();
        phone += 1;
        const { id } = await db.contact.create({
          data: {
            businessId,
            name: seed.name,
            phone: seed.phone === undefined ? `+9198500${String(10_000 + phone)}` : seed.phone,
            email: seed.email ?? null,
            city: seed.city ?? null,
            source: seed.source ?? 'manual',
            leadStatus: seed.leadStatus ?? 'new',
            customerSince: seed.customerSince ?? null,
            customFields: seed.custom ?? {},
            createdAt: seed.createdAt ?? NOW,
            lastActivityAt: seed.lastActivityAt ?? seed.createdAt ?? NOW,
            deletedAt: seed.deletedAt ?? null,
            createdByType: 'system',
          },
        });
        ids.set(seed.name, id);
        for (const name of seed.tags ?? []) {
          const nameKey = name.toLowerCase();
          const tag =
            (await db.contactTag.findFirst({ where: { nameKey } })) ??
            (await db.contactTag.create({ data: { businessId, name, nameKey } }));
          await db.contactTagLink.create({ data: { businessId, contactId: id, tagId: tag.id } });
          ids.set(`tag:${name}`, tag.id);
        }
        for (const [channel, status] of Object.entries(seed.consent ?? {})) {
          await consent(businessId, id, channel as ConsentChannel, status);
        }
        const touchIds: string[] = [];
        for (const [i, touch] of (seed.touches ?? []).entries()) {
          const row = await db.contactTouch.create({
            data: {
              businessId,
              contactId: id,
              source: touch.source,
              ref: `seed:${String(i)}`,
              occurredAt: touch.at,
              campaignId: touch.campaignId ?? null,
            },
          });
          touchIds.push(row.id);
        }
        if (touchIds.length > 0) {
          const data = { firstTouchId: touchIds[0] ?? null, lastTouchId: touchIds.at(-1) ?? null };
          await db.contact.update({ where: { id }, data });
        }
        return id;
      }),
  };
}
const consent = (
  businessId: string,
  contactId: string,
  channel: ConsentChannel,
  status: 'granted' | 'withdrawn',
) =>
  getContext().db.contactConsent.create({
    data: {
      businessId,
      contactId,
      channel,
      status,
      source: 'manual',
      wording: 'Said so',
      recordedByType: 'system',
    },
  });

const rules = (...items: SegmentRules['items']): SegmentRules =>
  segmentRulesSchema.parse({ match: 'all', items });
/** The names in a segment, sorted. */
async function names(w: World, input: SegmentRules, now = NOW): Promise<string[]> {
  const preview = await w.run(() => createSegments({ now: () => now }).preview(input));
  expect(preview.count).toBe(preview.contacts.length);
  return preview.contacts.map((c) => c.name ?? '').sort();
}
const saved = (w: World, input: SegmentRules, name = `Segment ${randomUUID()}`) =>
  asPerson(database, w.businessId, w.owner, async () => {
    const { row } = await createSegments({ now: () => NOW }).create({ name, rules: input });
    return row.id;
  });
async function collect(batches: AsyncIterable<RecipientBatch>) {
  const all: RecipientBatch[] = [];
  for await (const batch of batches) all.push(batch);
  return {
    contactIds: all.flatMap((b) => b.contactIds),
    excluded: all.map((b) => b.excluded),
    batches: all.length,
  };
}
async function refused(work: Promise<unknown>, code: string, reason?: string) {
  const error: unknown = await work.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof AppError)) throw new Error(`expected an AppError, got ${String(error)}`);
  expect(error.code, error.message).toBe(code);
  if (reason !== undefined) expect(error.details).toMatchObject({ reason });
  return error;
}

describe('what the rules match', () => {
  let w: World;
  const field: Record<'text' | 'number' | 'date' | 'choice', string> = {
    text: randomUUID(),
    number: randomUUID(),
    date: randomUUID(),
    choice: randomUUID(),
  };
  const choice = { a: randomUUID(), b: randomUUID() };
  let campaignId: string;
  beforeAll(async () => {
    w = await world('segments');
    await w.run(async () => {
      const { db } = getContext();
      const businessId = w.businessId;
      for (const [type, id] of [
        ['text', field.text],
        ['number', field.number],
        ['date', field.date],
        ['single_choice', field.choice],
      ] as const) {
        const row = await db.contactCustomField.create({
          data: {
            businessId,
            label: type,
            labelKey: type,
            createdByType: 'system',

            type,
            position: 1,
            choices:
              type === 'single_choice'
                ? [
                    { id: choice.a, label: 'A' },
                    { id: choice.b, label: 'B' },
                  ]
                : [],
          },
        });
        for (const [key, value] of Object.entries(field)) {
          if (value === id) field[key as keyof typeof field] = row.id;
        }
      }
      const draft = await db.campaignDraft.create({
        data: {
          businessId,
          adAccountExternalId: '1',
          adAccountName: 'Ads',
          adAccountCurrency: 'INR',
          adAccountTimezone: 'Asia/Kolkata',
          schemaVersion: 1,
          createdByType: 'system',
        },
      });
      const campaign = await db.campaign.create({
        data: {
          businessId,
          draftId: draft.id,
          status: 'failed',
          name: 'Winter',
          goal: 'leads',
          leadMethod: 'instant_form',
          adAccountExternalId: '1',
          adAccountName: 'Ads',
          currency: 'INR',
          timezone: 'Asia/Kolkata',
          budgetMinor: 1n,
          budgetType: 'daily',
          budgetLevel: 'campaign',
          requestedByType: 'system',
        },
      });
      campaignId = campaign.id;
    });
    await w.add({
      name: 'Asha',
      city: 'Chennai',
      email: 'asha@example.com',
      source: 'ad_lead',
      tags: ['VIP', 'Dental'],
      consent: { whatsapp: 'granted', email: 'withdrawn' },
      custom: {
        [field.text]: '50% off',
        [field.number]: 5,
        [field.date]: '2026-12-10',
        [field.choice]: choice.a,
      },
      createdAt: ago(3 * DAY),
      touches: [
        { source: 'import', at: ago(40 * DAY) },
        { source: 'meta_lead_ad', at: ago(3 * DAY), campaignId },
      ],
    });
    await w.add({
      name: 'Bala',
      city: 'chennai',
      leadStatus: 'customer',
      customerSince: ago(10 * DAY),
      tags: ['VIP'],
      custom: {
        [field.text]: '500 off',
        [field.number]: 10,
        [field.date]: '2026-12-20',
        [field.choice]: choice.b,
      },
      createdAt: ago(100 * DAY),
      lastActivityAt: ago(70 * DAY),
      touches: [{ source: 'meta_lead_ad', at: ago(1 * DAY) }],
    });
    // Has nothing at all.
    await w.add({ name: 'Chitra', createdAt: ago(1 * HOUR) });
    await w.add({
      name: 'Dev',
      city: 'Che_nai',
      source: 'import',
      phone: null,
      email: 'dev@example.com',
      consent: { whatsapp: 'granted' },
      touches: [{ source: 'import', at: ago(5 * DAY) }],
    });
    await w.add({ name: 'Gone', city: 'Chennai', tags: ['VIP'], deletedAt: NOW });
  });

  const tag = (name: string) => w.ids.get(`tag:${name}`) ?? '';
  const cases: [string, () => SegmentRule, string[]][] = [
    [
      'a city, whatever the capitals',
      () => ({ field: 'city', op: 'is', values: ['CHENNAI'] }),
      ['Asha', 'Bala'],
    ],
    [
      'not a city: also without one',
      () => ({ field: 'city', op: 'is_not', values: ['Chennai'] }),
      ['Chitra', 'Dev'],
    ],
    [
      '_ and % are letters',
      () => ({ field: 'city', op: 'is', values: ['Che_nai', '%', 'Ch%'] }),
      ['Dev'],
    ],
    [
      'any tag',
      () => ({ field: 'tag', op: 'any', tagIds: [tag('VIP'), tag('Dental')] }),
      ['Asha', 'Bala'],
    ],
    [
      'all tags',
      () => ({ field: 'tag', op: 'all', tagIds: [tag('VIP'), tag('Dental')] }),
      ['Asha'],
    ],
    [
      'no tag of these',
      () => ({ field: 'tag', op: 'none', tagIds: [tag('VIP')] }),
      ['Chitra', 'Dev'],
    ],
    [
      'source',
      () => ({ field: 'source', op: 'is_not', values: ['import'] }),
      ['Asha', 'Bala', 'Chitra'],
    ],
    ['lead status', () => ({ field: 'lead_status', op: 'is', values: ['customer'] }), ['Bala']],
    [
      'first touch',
      () => ({ field: 'touch_source', touch: 'first', op: 'is', values: ['import'] }),
      ['Asha', 'Dev'],
    ],
    [
      'last touch is not: also without one',
      () => ({ field: 'touch_source', touch: 'last', op: 'is_not', values: ['meta_lead_ad'] }),
      ['Chitra', 'Dev'],
    ],
    [
      'campaign',
      () => ({ field: 'touch_campaign', touch: 'last', op: 'is', campaignIds: [campaignId] }),
      ['Asha'],
    ],
    [
      'not this campaign: also none',
      () => ({ field: 'touch_campaign', touch: 'last', op: 'is_not', campaignIds: [campaignId] }),
      ['Bala', 'Chitra', 'Dev'],
    ],
    [
      'touch within',
      () => ({
        field: 'touch_date',
        touch: 'last',
        when: { op: 'within', amount: 48, unit: 'hours' },
      }),
      ['Bala'],
    ],
    [
      'touch not within: never without one',
      () => ({
        field: 'touch_date',
        touch: 'last',
        when: { op: 'not_within', amount: 48, unit: 'hours' },
      }),
      ['Asha', 'Dev'],
    ],
    [
      'no activity: a touch counts, whatever the row said before',
      () => ({ field: 'last_activity', when: { op: 'not_within', amount: 2, unit: 'days' } }),
      ['Asha'],
    ],
    [
      'created',
      () => ({ field: 'created', when: { op: 'not_within', amount: 2, unit: 'days' } }),
      ['Asha', 'Bala'],
    ],
    [
      'customer since',
      () => ({ field: 'customer_since', when: { op: 'within', amount: 90, unit: 'days' } }),
      ['Bala'],
    ],
    [
      'consent given',
      () => ({ field: 'consent', channel: 'whatsapp', op: 'is', values: ['granted'] }),
      ['Asha', 'Dev'],
    ],
    [
      'consent not given: also none',
      () => ({ field: 'consent', channel: 'whatsapp', op: 'is_not', values: ['granted'] }),
      ['Bala', 'Chitra'],
    ],
    [
      'consent withdrawn or none',
      () => ({ field: 'consent', channel: 'email', op: 'is', values: ['withdrawn'] }),
      ['Asha'],
    ],
    [
      'every consent state excluded: nobody',
      () => ({
        field: 'consent',
        channel: 'email',
        op: 'is_not',
        values: ['granted', 'withdrawn', 'none'],
      }),
      [],
    ],
    [
      'text',
      () => ({
        field: 'custom_field',
        fieldId: field.text,
        type: 'text',
        condition: { op: 'is', value: '50% off' },
      }),
      ['Asha'],
    ],
    [
      'text contains, % is a letter',
      () => ({
        field: 'custom_field',
        fieldId: field.text,
        type: 'text',
        condition: { op: 'contains', value: '50% O' },
      }),
      ['Asha'],
    ],
    [
      'text is not: also without one',
      () => ({
        field: 'custom_field',
        fieldId: field.text,
        type: 'text',
        condition: { op: 'is_not', value: '50% off' },
      }),
      ['Bala', 'Chitra', 'Dev'],
    ],
    [
      'is set',
      () => ({
        field: 'custom_field',
        fieldId: field.text,
        type: 'text',
        condition: { op: 'is_set' },
      }),
      ['Asha', 'Bala'],
    ],
    [
      'is not set',
      () => ({
        field: 'custom_field',
        fieldId: field.number,
        type: 'number',
        condition: { op: 'is_not_set' },
      }),
      ['Chitra', 'Dev'],
    ],
    [
      'a number, not a text',
      () => ({
        field: 'custom_field',
        fieldId: field.number,
        type: 'number',
        condition: { op: 'between', min: 6 },
      }),
      ['Bala'],
    ],
    [
      'a day',
      () => ({
        field: 'custom_field',
        fieldId: field.date,
        type: 'date',
        condition: { op: 'between', from: '2026-12-01', to: '2026-12-10' },
      }),
      ['Asha'],
    ],
    [
      'a choice',
      () => ({
        field: 'custom_field',
        fieldId: field.choice,
        type: 'single_choice',
        condition: { op: 'is_not', values: [choice.a] },
      }),
      ['Bala', 'Chitra', 'Dev'],
    ],
  ];
  it.each(cases)('%s', async (_name, rule, expected) => {
    expect(await names(w, rules(rule()))).toEqual(expected);
  });

  it('several rules about touches: each about its own touch, AND and OR kept', async () => {
    const from =
      (source: 'meta_lead_ad' | 'import') =>
      (touch: 'first' | 'last'): SegmentRule => ({
        field: 'touch_source',
        touch,
        op: 'is',
        values: [source],
      });
    const isMeta = from('meta_lead_ad');
    const imported = from('import');
    const recent: SegmentRule = {
      field: 'touch_date',
      touch: 'last',
      when: { op: 'within', amount: 48, unit: 'hours' },
    };
    const otherCampaign: SegmentRule = {
      field: 'touch_campaign',
      touch: 'last',
      op: 'is_not',
      campaignIds: [campaignId],
    };
    expect(await names(w, rules(isMeta('last'), recent))).toEqual(['Bala']);
    expect(await names(w, { match: 'any', items: [imported('last'), recent] })).toEqual([
      'Bala',
      'Dev',
    ]);
    expect(await names(w, rules(imported('first'), isMeta('last')))).toEqual(['Asha']);
    expect(await names(w, rules(isMeta('last'), otherCampaign))).toEqual(['Bala']);
    expect(await names(w, rules(isMeta('last'), imported('last')))).toEqual([]);
  });

  it('AND and OR, one level deep', async () => {
    const chennai: SegmentRule = { field: 'city', op: 'is', values: ['Chennai'] };
    const imported: SegmentRule = { field: 'source', op: 'is', values: ['import'] };
    const lead: SegmentRule = { field: 'lead_status', op: 'is', values: ['new'] };
    expect(await names(w, rules(lead, { match: 'any', items: [chennai, imported] }))).toEqual([
      'Asha',
      'Dev',
    ]);
    expect(
      await names(w, { match: 'any', items: [imported, { match: 'all', items: [chennai, lead] }] }),
    ).toEqual(['Asha', 'Dev']);
  });

  it('calendar days are the business’s: 1 Dec starts at 18:30 UTC the day before', async () => {
    const own = await world('segment-days');
    await own.add({ name: 'before', createdAt: new Date('2026-11-30T18:29:59.999Z') });
    await own.add({ name: 'first', createdAt: new Date('2026-11-30T18:30:00.000Z') });
    await own.add({ name: 'last', createdAt: new Date('2026-12-31T18:29:59.999Z') });
    await own.add({ name: 'after', createdAt: new Date('2026-12-31T18:30:00.000Z') });
    const created = (when: Extract<SegmentRule, { field: 'created' }>['when']) =>
      names(own, rules({ field: 'created', when }));
    expect(await created({ op: 'this_month' })).toEqual(['first', 'last']);
    expect(await created({ op: 'between', from: '2026-12-01', to: '2026-12-31' })).toEqual([
      'first',
      'last',
    ]);
    expect(await created({ op: 'between', to: '2026-11-30' })).toEqual(['before']);
  });
});

describe('the four ready segments', () => {
  it('every business has them, and they find who they say', async () => {
    const w = await world('segment-presets');
    const service = createSegments({ now: () => NOW });
    const presets = await w.run(() => service.list({ limit: 100 }));
    expect(presets.data.map((s) => [s.row.presetKey, s.issues]).sort()).toEqual([
      ['inactive_60_days', []],
      ['meta_leads_this_month', []],
      ['new_leads_waiting', []],
      ['recent_customers', []],
    ]);
    await w.add({
      name: 'waiting',
      source: 'ad_lead',
      touches: [{ source: 'meta_lead_ad', at: ago(3 * DAY) }],
    });
    await w.add({
      name: 'fresh',
      source: 'form',
      touches: [{ source: 'website_form', at: ago(2 * HOUR) }],
    });
    await w.add({
      name: 'contacted',
      source: 'ad_lead',
      leadStatus: 'contacted',
      touches: [{ source: 'meta_lead_ad', at: ago(50 * DAY) }],
    });
    await w.add({
      name: 'imported',
      source: 'import',
      touches: [{ source: 'import', at: ago(5 * DAY) }],
    });
    await w.add({
      name: 'customer',
      leadStatus: 'customer',
      customerSince: ago(80 * DAY),
      createdAt: ago(99 * DAY),
      lastActivityAt: ago(61 * DAY),
    });
    const of = (key: string) =>
      w.run(async () => {
        const id = presets.data.find((s) => s.row.presetKey === key)?.row.id ?? '';
        const page = await service.contacts(id, { limit: 50 });
        return page.data.map((c) => c.name).sort();
      });
    expect(await of('new_leads_waiting')).toEqual(['waiting']);
    expect(await of('recent_customers')).toEqual(['customer']);
    expect(await of('meta_leads_this_month')).toEqual(['waiting']);
    expect(await of('inactive_60_days')).toEqual(['customer']);
  });
});

describe('rules cannot reach further than the business', () => {
  it('another business’s tag, field and campaign are unknown, and its contacts never found', async () => {
    const [mine, theirs] = [await world('segment-a'), await world('segment-b')];
    await mine.add({ name: 'mine', city: 'Pune' });
    await theirs.add({ name: 'theirs', city: 'Pune', tags: ['Theirs'] });
    expect(await names(mine, rules({ field: 'city', op: 'is', values: ['Pune'] }))).toEqual([
      'mine',
    ]);
    const theirTag = theirs.ids.get('tag:Theirs') ?? '';
    for (const op of ['any', 'all', 'none'] as const) {
      const input = rules({ field: 'tag', op, tagIds: [theirTag] });
      const error = await refused(names(mine, input), 'VALIDATION_ERROR');
      expect(error.details).toMatchObject({
        issues: [{ path: 'rules.items.0', code: 'unknown_tag' }],
      });
      await refused(saved(mine, input), 'VALIDATION_ERROR');
    }
    const id = await saved(theirs, rules({ field: 'city', op: 'is', values: ['Pune'] }));
    const service = createSegments();
    const attempts: (() => Promise<unknown>)[] = [
      () => service.get(id),
      () => service.count(id),
      () => service.contacts(id, { limit: 5 }),
      () => service.update(id, { name: 'Mine now' }),
      () => service.remove(id),
      () => collect(segments.resolve(getContext(), id, { channel: 'whatsapp' })),
      () => segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
    ];
    for (const work of attempts) {
      await refused(mine.run(work), 'NOT_FOUND');
    }
    const snapshot = await theirs.run(() =>
      segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
    );
    await refused(
      mine.run(() => segments.getSnapshot(getContext(), snapshot.id)),
      'NOT_FOUND',
    );
    await refused(
      mine.run(() => collect(segments.snapshotRecipients(getContext(), snapshot.id))),
      'NOT_FOUND',
    );
    // A context of one business used inside another one's request.
    const other = await theirs.run(() => Promise.resolve(getContext()));
    await expect(
      mine.run(() => collect(segments.resolve(other, id, { channel: 'whatsapp' }))),
    ).rejects.toThrow('not the current context');
  });

  it('the same rules in two businesses are counted apart, also from memory', async () => {
    const [a, b] = [await world('segment-cache-a'), await world('segment-cache-b')];
    await a.add({ name: 'one', city: 'Pune' });
    const service = createSegments();
    const input = rules({ field: 'city', op: 'is', values: ['Pune'] });
    expect((await a.run(() => service.preview(input))).count).toBe(1);
    expect((await b.run(() => service.preview(input))).count).toBe(0);
  });

  it('text in a rule stays text', async () => {
    const w = await world('segment-text');
    await w.add({ name: 'x', city: 'Pune' });
    for (const value of [
      "' OR '1'='1",
      '"; DROP TABLE contacts; --',
      '\\',
      '%',
      '$1',
      '{"not":null}',
    ]) {
      expect(await names(w, rules({ field: 'city', op: 'is', values: [value] })), value).toEqual(
        [],
      );
    }
    // Not even rows changed by hand become a filter.
    const id = await saved(w, rules({ field: 'city', op: 'is', values: ['Pune'] }));
    const bad = { match: 'all', items: [{ field: 'city', op: 'is', values: [{ not: null }] }] };
    await w.run(() =>
      getContext().db.contactSegment.update({ where: { id }, data: { rules: bad } }),
    );
    await expect(w.run(() => createSegments().contacts(id, { limit: 5 }))).rejects.toThrow();
  });
});

describe('saved segments', () => {
  it('a segment whose tag is deleted is refused, never widened', async () => {
    const w = await world('segment-stale');
    await w.add({ name: 'tagged', tags: ['Do not call'] });
    await w.add({ name: 'other' });
    const tagId = w.ids.get('tag:Do not call') ?? '';
    const id = await saved(w, rules({ field: 'tag', op: 'none', tagIds: [tagId] }));
    await w.run(async () => {
      const { db } = getContext();
      await db.contactTagLink.deleteMany({ where: { tagId } });
      await db.contactTag.delete({ where: { id: tagId } });
    });
    const service = createSegments();
    expect((await w.run(() => service.get(id))).issues).toEqual([
      expect.objectContaining({ path: 'rules.items.0', code: 'unknown_tag' }),
    ]);
    const attempts: (() => Promise<unknown>)[] = [
      () => service.count(id),
      () => service.contacts(id, { limit: 5 }),
      () => collect(segments.resolve(getContext(), id, { channel: 'whatsapp' })),
      () => segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
    ];
    for (const work of attempts) {
      await refused(w.run(work), 'CONFLICT', 'segment_needs_attention');
    }
  });

  it('one name once, at the same moment too; free again after a delete; the log has no rule values', async () => {
    const w = await world('segment-names');
    const input = rules({ field: 'city', op: 'is', values: ['Secret City'] });
    const both = await Promise.allSettled([saved(w, input, 'Pune'), saved(w, input, 'PUNE')]);
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const id = both.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))[0] ?? '';
    await refused(saved(w, input, 'pune'), 'CONFLICT', 'segment_name_taken');
    const service = createSegments();
    await asPerson(database, w.businessId, w.owner, () => service.update(id, { name: 'Poona' }));
    await asPerson(database, w.businessId, w.owner, () => service.remove(id));
    await refused(
      w.run(() => service.get(id)),
      'NOT_FOUND',
    );
    await saved(w, input, 'Poona');
    const log = (await activityOf(database, w.businessId)).filter((e) =>
      e.action.startsWith('segment.'),
    );
    expect(log.map((e) => e.action).sort()).toEqual([
      'segment.created',
      'segment.created',
      'segment.deleted',
      'segment.updated',
    ]);
    expect(JSON.stringify(log)).not.toContain('Secret City');
  });
});

describe('who a message reaches', () => {
  const everyone = rules({ field: 'lead_status', op: 'is', values: ['new'] });
  async function audience(label: string) {
    const w = await world(label);
    await w.add({ name: 'yes 1', consent: { whatsapp: 'granted' } });
    await w.add({ name: 'yes 2', consent: { whatsapp: 'granted' } });
    await w.add({ name: 'yes 3', consent: { whatsapp: 'granted' } });
    await w.add({ name: 'none' });
    await w.add({ name: 'stopped', consent: { whatsapp: 'withdrawn' } });
    await w.add({
      name: 'no phone',
      phone: null,
      email: 'n@example.com',
      consent: { whatsapp: 'granted' },
    });
    return { w, id: await saved(w, everyone) };
  }
  const idsOf = (w: World, ...who: string[]) => who.map((name) => w.ids.get(name) ?? '').sort();

  it('batches with only those who may be messaged, and the others by reason', async () => {
    const { w, id } = await audience('resolve');
    const result = await w.run(() =>
      collect(segments.resolve(getContext(), id, { channel: 'whatsapp', batchSize: 4 })),
    );
    expect(result.batches).toBe(2);
    expect(result.contactIds.sort()).toEqual(idsOf(w, 'yes 1', 'yes 2', 'yes 3'));
    expect(result.excluded).toEqual([{ no_consent: 1 }, { withdrawn: 1, no_phone: 1 }]);
    // The number the builder shows is the number that is reached: the same rule, counted another way.
    const counted = await w.run(() => createSegments().count(id, 'whatsapp'));
    expect(counted).toMatchObject({
      count: 6,
      reachable: {
        channel: 'whatsapp',
        allowed: 3,
        excluded: { no_consent: 1, withdrawn: 1, no_phone: 1 },
      },
    });
    const all = [...w.ids.values()];
    const filtered = await w.run(() => contactConsent.filterEligible(all, 'whatsapp'));
    expect(filtered.allowed).toHaveLength(3);
    await expect(
      w.run(() =>
        collect(segments.resolve(getContext(), id, { channel: 'whatsapp', batchSize: 0 })),
      ),
    ).rejects.toThrow(RangeError);
  });

  it('a snapshot: nobody joins later, who withdrew or was deleted since is left out', async () => {
    const { w, id } = await audience('snapshot');
    const snapshot = await w.run(() =>
      segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
    );
    expect(snapshot).toMatchObject({
      matched: 6,
      recipients: 3,
      excluded: { no_consent: 1, withdrawn: 1, no_phone: 1 },
    });
    await w.add({ name: 'late', consent: { whatsapp: 'granted' } });
    await w.run(async () => {
      const { db } = getContext();
      await consent(w.businessId, w.ids.get('yes 1') ?? '', 'whatsapp', 'withdrawn');
      // Said yes only now: was not on the approved list.
      await consent(w.businessId, w.ids.get('none') ?? '', 'whatsapp', 'granted');
      await db.contact.update({
        where: { id: w.ids.get('yes 2') ?? '' },
        data: { deletedAt: NOW },
      });
      // Changing the segment does not change what was approved.
      await db.contactSegment.update({
        where: { id },
        data: { rules: rules({ field: 'lead_status', op: 'is', values: ['lost'] }) },
      });
    });
    const now = await w.run(() =>
      collect(segments.snapshotRecipients(getContext(), snapshot.id, { batchSize: 2 })),
    );
    expect(now.contactIds).toEqual(idsOf(w, 'yes 3'));
    expect((await w.run(() => segments.getSnapshot(getContext(), snapshot.id))).recipients).toBe(3);
  });

  describe('with an approval', () => {
    const action = defineAction({
      type: 'test.segment_message',
      permission: 'drafts.write',
      needsApproval: true,
      input: z.strictObject({ snapshotId: z.uuid(), channel: z.enum(['whatsapp', 'email']) }),
      job: jobType({
        name: 'test.segment_message',
        queue: 'default',
        actor: 'system',
        schema: jobPayloadBaseSchema.extend({
          snapshotId: z.uuid(),
          approvalId: z.uuid().optional(),
        }),
      }),
      toJobPayload: ({ snapshotId }, base) => ({ ...base, snapshotId }),
      describe: () => ({ title: 'Test', summary: 'A test.', details: [] }),
      recipientSnapshot: { snapshotId: (i) => i.snapshotId, channel: (i) => i.channel },
    });
    const actions = createActionRegistry([action]);
    const gateway = createGateway({ platform: database.platform, actions });
    const approvals = createApprovals({ database, platform: database.platform, actions });

    it('shows the snapshot’s count, and is refused once nobody on the list may be messaged', async () => {
      const { w, id } = await audience('segment-approval');
      const { id: snapshotId } = await w.run(() =>
        segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
      );
      const request = { type: action.type, input: { snapshotId, channel: 'whatsapp' } };
      const result = await asPerson(database, w.businessId, w.editor, () =>
        gateway.execute(request),
      );
      if (result.outcome !== 'pending_approval') throw new Error('expected an approval');
      expect(result.recipients).toEqual({ allowed: 3, excluded: 3 });
      const asOwner = <T>(work: () => Promise<T>) =>
        asPerson(database, w.businessId, w.owner, work);
      const approval = await asOwner(() => approvals.get(result.approvalId));
      expect(approval.details).toContainEqual({
        label: 'Will be sent to',
        value: expect.stringMatching(/^3 contacts/) as string,
      });
      await w.run(async () => {
        for (const name of ['yes 1', 'yes 2', 'yes 3']) {
          await consent(w.businessId, w.ids.get(name) ?? '', 'whatsapp', 'withdrawn');
        }
      });
      await refused(
        asOwner(() => approvals.approve(result.approvalId)),
        'CONFLICT',
        'action_no_longer_allowed',
      );
      const error = await refused(
        asOwner(() => gateway.execute(request)),
        'CONFLICT',
        'no_eligible_recipients',
      );
      expect(JSON.stringify(error.details)).not.toContain(w.ids.get('yes 1'));
    });

    it('counts for the AI’s Autopilot limit, although the action names no number', async () => {
      const { w, id } = await audience('segment-autopilot');
      const { id: snapshotId } = await w.run(() =>
        segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
      );
      const setLimit = (maxPeopleReached: number) =>
        w.run(async () => {
          const { db } = getContext();
          await db.business.updateMany({ data: { autonomyLevel: 'autopilot' } });
          await db.businessSetting.deleteMany({ where: { key: AUTOPILOT_LIMITS_SETTING } });
          await db.businessSetting.create({
            data: {
              businessId: w.businessId,
              key: AUTOPILOT_LIMITS_SETTING,
              value: { maxPeopleReached },
            },
          });
        });
      const ask = () =>
        asAi(database, w.businessId, w.owner, () =>
          gateway.execute({
            type: action.type,
            input: { snapshotId, channel: 'whatsapp' },
            reason: 'Offer',
          }),
        );
      await setLimit(2);
      expect((await ask()).outcome).toBe('pending_approval');
      await setLimit(3);
      expect((await ask()).outcome).toBe('queued');
    });

    it('a snapshot for WhatsApp is not for email', async () => {
      const { w, id } = await audience('segment-channel');
      const { id: snapshotId } = await w.run(() =>
        segments.snapshot(getContext(), { segmentId: id, channel: 'whatsapp' }),
      );
      const request = { type: action.type, input: { snapshotId, channel: 'email' } };
      await expect(
        asPerson(database, w.businessId, w.owner, () => gateway.execute(request)),
      ).rejects.toThrow('The snapshot is for whatsapp');
    });
  });
});
