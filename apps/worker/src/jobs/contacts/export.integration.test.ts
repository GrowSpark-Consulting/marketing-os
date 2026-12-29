/**
 * The contact export job (Week 2 plan day 12; D19, D24): filters, columns, formula neutralising,
 * UTF-8 BOM, the row cap and the clean-up. Real PostgreSQL and MinIO.
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext, majorUnits } from '@marketing-os/core';
import { createS3Storage, storageConfigFromEnv, type Storage } from '@marketing-os/storage';
import { afterAll, describe, expect, it } from 'vitest';
import { createBrainHarness, type TestBusiness } from '../../test/brain-harness.js';
import {
  contactExportCleanupHandler,
  contactExportRunHandler,
  contactFileCleanupHandler,
} from './export.js';

const { database, createBusiness, as, run, base } = createBrainHarness('export');
const config = storageConfigFromEnv(process.env);
if (config === undefined) throw new Error('STORAGE_ENDPOINT is not set (pnpm infra:up).');
const storage: Storage = createS3Storage({ config });

afterAll(async () => {
  await database.close();
});

async function addContact(
  business: TestBusiness,
  data: {
    name: string;
    phone?: string;
    leadStatus?: 'new' | 'contacted' | 'customer' | 'lost';
    value?: bigint;
    custom?: object;
  },
) {
  return as(business, () =>
    getContext().db.contact.create({
      data: {
        businessId: business.businessId,
        name: data.name,
        phone: data.phone ?? null,
        email: null,
        source: 'manual',
        leadStatus: data.leadStatus ?? 'new',
        ...(data.leadStatus === 'customer'
          ? {
              customerValueMinor: data.value ?? 0n,
              customerValueCurrency: 'INR',
              customerSince: new Date(),
            }
          : {}),
        customFields: (data.custom ?? {}) as never,
        createdByType: 'user',
        createdByUserId: business.userId,
      },
    }),
  );
}

async function exportRow(business: TestBusiness, filters: object) {
  const id = randomUUIDv7();
  await as(business, () =>
    getContext().db.contactExport.create({
      data: {
        id,
        businessId: business.businessId,
        filters: filters as never,
        createdByUserId: business.userId,
      },
    }),
  );
  return id;
}

const readCsv = async (business: TestBusiness, key: string) =>
  new TextDecoder('utf-8', { ignoreBOM: true }).decode(
    await as(business, () => storage.read(key as never)),
  );

describe('contact export', () => {
  it('writes the filtered contacts with every column, neutralised, in UTF-8 with BOM', async () => {
    const business = await createBusiness('csv');
    const field = await as(business, () =>
      getContext().db.contactCustomField.create({
        data: {
          businessId: business.businessId,
          label: 'Plan',
          labelKey: 'plan',
          createdByType: 'user',
          type: 'single_choice',
          choices: [{ id: 'c1', label: 'Gold' }],
          position: 0,
        },
      }),
    );
    const lead = await addContact(business, {
      name: '=HYPERLINK("http://evil")',
      phone: '+919840011111',
      custom: { [field.id]: 'c1' },
    });
    await addContact(business, {
      name: 'प्रिया',
      phone: '+919840022222',
      leadStatus: 'customer',
      value: 150_000n,
    });
    await as(business, () =>
      getContext().db.contactConsent.create({
        data: {
          businessId: business.businessId,
          contactId: lead.id,
          channel: 'whatsapp',
          status: 'granted',
          source: 'import',
          wording: 'x',
          recordedAt: new Date('2026-12-19T06:30:00Z'),
          recordedByType: 'user',
          recordedByUserId: business.userId,
        },
      }),
    );

    const all = await exportRow(business, {});
    await run(contactExportRunHandler({ storage }), { ...base(business), exportId: all });
    const done = await as(business, () =>
      getContext().db.contactExport.findFirstOrThrow({ where: { id: all } }),
    );
    expect(done).toMatchObject({ status: 'completed', rowCount: 2 });
    expect(done.fileName).toMatch(/^contacts-\d{4}-\d{2}-\d{2}\.csv$/);
    // files-temp, under the `exports/` lifecycle prefix (expired after 1 day as a backup).
    expect(done.storageKey).toBe(`exports/businesses/${business.businessId}/${all}/contacts.csv`);
    const csv = await readCsv(business, done.storageKey ?? '');
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe(
      '\uFEFFName,Phone,Email,City,Source,Lead status,Customer value,Currency,Tags,WhatsApp consent,WhatsApp consent date,Email consent,Email consent date,Created,Plan',
    );
    // Newest first: the customer, then the lead.
    expect(lines[1]).toMatch(
      /^प्रिया,\+919840022222,,,manual,customer,1500\.00,INR,,,,,,\d{4}-\d{2}-\d{2} \d{2}:\d{2},$/,
    );
    expect(lines[2]).toContain(`"'=HYPERLINK(""http://evil"")",+919840011111`);
    expect(lines[2]).toContain('granted,2026-12-19 12:00,'); // Asia/Kolkata
    expect(lines[2]?.endsWith(',Gold')).toBe(true);

    const leads = await exportRow(business, { leadStatus: ['new', 'contacted'] });
    await run(contactExportRunHandler({ storage }), { ...base(business), exportId: leads });
    const leadFile = await as(business, () =>
      getContext().db.contactExport.findFirstOrThrow({ where: { id: leads } }),
    );
    expect(leadFile).toMatchObject({ rowCount: 1 });
    expect(leadFile.fileName).toMatch(/^leads-/);

    const activity = await as(business, () =>
      getContext().db.activityLog.findMany({ where: { entityId: all } }),
    );
    expect(activity.map((a) => [a.action, a.metadata])).toEqual([
      ['contacts.export_completed', { rowCount: 2 }],
    ]);

    // The clean-up deletes the file once it has expired, not before.
    const cleanupNow = contactExportCleanupHandler({ storage });
    expect(await run(cleanupNow, { ...base(business), exportId: all })).toEqual({
      outcome: 'kept',
    });
    const later = contactExportCleanupHandler({
      storage,
      now: () => new Date(Date.now() + 25 * 3600_000),
    });
    expect(await run(later, { ...base(business), exportId: all })).toEqual({ outcome: 'deleted' });
    await expect(readCsv(business, done.storageKey ?? '')).rejects.toThrow();
  });

  it('fails as too_many_rows over the cap', async () => {
    const business = await createBusiness('cap');
    await addContact(business, { name: 'A', phone: '+919840033333' });
    await addContact(business, { name: 'B', phone: '+919840044444' });
    const id = await exportRow(business, {});
    await run(contactExportRunHandler({ storage, maxRows: 1 }), {
      ...base(business),
      exportId: id,
    });
    const row = await as(business, () =>
      getContext().db.contactExport.findFirstOrThrow({ where: { id } }),
    );
    expect(row).toMatchObject({
      status: 'failed',
      failureReason: 'too_many_rows',
      storageKey: null,
    });
  });

  it('formats minor units', () => {
    expect(majorUnits(150_000n, 2)).toBe('1500.00');
    expect(majorUnits(5n, 2)).toBe('0.05');
    expect(majorUnits(1500n, 0)).toBe('1500');
  });
});

it('deletes the file about one contact, and is safe to run again (D37)', async () => {
  const business = await createBusiness('contact-file');
  const fileId = randomUUIDv7();
  const other = randomUUIDv7();
  const write = (objectId: string) =>
    as(business, () =>
      storage.write(
        { area: 'exports', objectId, name: 'contact-data.csv', contentType: 'text/csv' },
        new TextEncoder().encode('Section'),
      ),
    );
  const [key, kept] = [await write(fileId), await write(other)];
  for (let i = 0; i < 2; i += 1) {
    await run(contactFileCleanupHandler({ storage }), { ...base(business), fileId });
  }
  expect(await as(business, () => storage.head(key))).toBeNull();
  expect(await as(business, () => storage.head(kept))).not.toBeNull();
  await as(business, () => storage.delete(kept));
});
