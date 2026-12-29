/**
 * The backfill of the Week 5 migration (D34): a throwaway database gets every migration before it, contacts as they were
 * stored then, and then the migration itself. Checks the touches, the first and last one, the credit for a sale, the
 * last activity, the consent state and the ready segments.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { afterAll, beforeAll, expect, it } from 'vitest';

const databaseUrl = process.env.DATABASE_URL;
if (databaseUrl === undefined || databaseUrl === '') {
  throw new Error('DATABASE_URL is not set. Start Docker (pnpm infra:up) and create .env.');
}
const MIGRATION = '20261228163000_day29_touches_and_segments';
const folder = fileURLToPath(new URL('../prisma/migrations', import.meta.url));
const databaseName = `mos_backfill_test_${randomBytes(4).toString('hex')}`;
const sqlOf = (name: string) => readFileSync(`${folder}/${name}/migration.sql`, 'utf8');

let admin: Client;
let db: Client;
const [business, manual, lead, imported, customer] = Array.from({ length: 5 }, () => randomUUID());
const [importId, metaLead, websiteLead] = Array.from({ length: 3 }, () => randomUUID());

async function insert(table: string, row: Record<string, unknown>) {
  const names = Object.keys(row);
  await db.query(
    `INSERT INTO "${table}" (${names.map((n) => `"${n}"`).join(', ')})
     VALUES (${names.map((_, i) => `$${String(i + 1)}`).join(', ')})`,
    Object.values(row),
  );
}
const contact = (id: string | undefined, source: string, created: string, more: object = {}) =>
  insert('contacts', {
    id,
    business_id: business,
    phone: '+919840011111',
    source,
    created_by_type: 'system',
    created_at: created,
    ...more,
  });
const event = (contactId: string | undefined, type: string, at: string, data: object) =>
  insert('contact_events', {
    id: randomUUID(),
    business_id: business,
    contact_id: contactId,
    type,
    actor_type: 'system',
    data: JSON.stringify(data),
    occurred_at: at,
  });
const consent = (status: string, at: string) =>
  insert('contact_consents', {
    id: randomUUID(),
    business_id: business,
    contact_id: manual,
    channel: 'whatsapp',
    status,
    source: 'manual',
    recorded_by_type: 'system',
    recorded_at: at,
  });

beforeAll(async () => {
  admin = new Client({ connectionString: databaseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${databaseName}`);
  const url = new URL(databaseUrl);
  url.pathname = `/${databaseName}`;
  db = new Client({ connectionString: url.toString() });
  await db.connect();
  const names = readdirSync(folder)
    .filter((name) => /^\d{14}_/.test(name) && name < MIGRATION)
    .sort();
  for (const name of names) await db.query(sqlOf(name));

  await insert('businesses', { id: business, name: 'Old', slug: 'old' });
  // Added by hand, then sent a form, then a lead of Meta; a note last. Said yes to WhatsApp, then stopped.
  await contact(manual, 'manual', '2026-12-01T00:00:00Z');
  await insert('website_leads', {
    id: websiteLead,
    business_id: business,
    submission_id: randomUUID(),
    site_id: randomUUID(),
    form_id: randomUUID(),
    page_path: '/',
    contact_id: manual,
    outcome: 'matched',
    utm: JSON.stringify({ source: 'google' }),
    submitted_at: '2026-12-05T00:00:00Z',
  });
  await event(manual, 'note.added', '2026-12-20T00:00:00Z', { text: 'x' });
  await event(manual, 'contact.updated', '2026-12-25T00:00:00Z', {});
  await consent('granted', '2026-12-02T00:00:00Z');
  await consent('withdrawn', '2026-12-03T00:00:00Z');
  // A lead, whose lead row says when.
  await contact(lead, 'ad_lead', '2026-12-10T00:05:00Z');
  await insert('meta_leads', {
    id: metaLead,
    business_id: business,
    meta_lead_id: '1',
    meta_form_id: '2',
    meta_page_id: '3',
    meta_campaign_id: '44',
    contact_id: lead,
    contact_outcome: 'created',
    via: 'webhook',
    submitted_at: '2026-12-10T00:00:00Z',
  });
  // Imported: said twice in the timeline, one touch.
  await contact(imported, 'import', '2026-12-11T00:00:00Z');
  await event(imported, 'contact.created', '2026-12-11T00:00:00Z', { source: 'import', importId });
  await event(imported, 'contact.imported', '2026-12-11T00:00:00Z', { importId });
  // A form without a stored lead; became a customer, and was imported again after that.
  await contact(customer, 'form', '2026-12-01T00:00:00Z', {
    lead_status: 'customer',
    customer_since: '2026-12-10T00:00:00Z',
  });
  await event(customer, 'contact.imported', '2026-12-15T00:00:00Z', { importId });

  await db.query(sqlOf(MIGRATION));
}, 180_000);

afterAll(async () => {
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await admin.end();
}, 180_000);

it('gives every old contact its touches, in the order they happened', async () => {
  const { rows } = await db.query<Record<string, unknown>>(
    `SELECT c.id, array_agg(t.source::text || ' ' || t.ref ORDER BY t.occurred_at) AS touches,
       bool_and(t.id::text LIKE '________-____-7%') AS uuid_v7,
       max(f.source::text) AS first, max(l.source::text) AS last,
       max(cf.source::text) AS sale_first, max(cl.source::text) AS sale_last,
       max(c.last_activity_at) AS activity, max(c.whatsapp_consent::text) AS whatsapp, max(c.email_consent::text) AS email
     FROM contacts c JOIN contact_touches t ON t.contact_id = c.id
     JOIN contact_touches f ON f.id = c.first_touch_id JOIN contact_touches l ON l.id = c.last_touch_id
     LEFT JOIN contact_touches cf ON cf.id = c.customer_first_touch_id
     LEFT JOIN contact_touches cl ON cl.id = c.customer_last_touch_id GROUP BY c.id`,
  );
  const of = (id: string | undefined) => rows.find((row) => row.id === id);
  const none = { sale_first: null, sale_last: null, whatsapp: null, email: null, uuid_v7: true };
  expect(of(manual)).toEqual({
    ...none,
    id: manual,
    touches: [`manual contact:${manual ?? ''}`, `website_form lead:${websiteLead ?? ''}`],
    first: 'manual',
    last: 'website_form',
    activity: new Date('2026-12-20T00:00:00Z'),
    whatsapp: 'withdrawn',
  });
  expect(of(lead)).toEqual({
    ...none,
    id: lead,
    touches: [`meta_lead_ad lead:${metaLead ?? ''}`],
    first: 'meta_lead_ad',
    last: 'meta_lead_ad',
    activity: new Date('2026-12-10T00:05:00Z'),
  });
  expect(of(imported)).toEqual({
    ...none,
    id: imported,
    touches: [`import import:${importId ?? ''}`],
    first: 'import',
    last: 'import',
    activity: new Date('2026-12-11T00:00:00Z'),
  });
  expect(of(customer)).toEqual({
    ...none,
    id: customer,
    touches: [`website_form contact:${customer ?? ''}`, `import import:${importId ?? ''}`],
    first: 'website_form',
    last: 'import',
    // The import came after the sale: it gets no credit for it.
    sale_first: 'website_form',
    sale_last: 'website_form',
    activity: new Date('2026-12-01T00:00:00Z'),
  });
  const touch = await db.query(
    'SELECT meta_campaign_id, utm FROM contact_touches WHERE ref = ANY($1) ORDER BY occurred_at',
    [[`lead:${websiteLead ?? ''}`, `lead:${metaLead ?? ''}`]],
  );
  expect(touch.rows).toEqual([
    { meta_campaign_id: null, utm: { source: 'google' } },
    { meta_campaign_id: '44', utm: {} },
  ]);
});

it('gives every existing business the ready segments', async () => {
  const { rows } = await db.query(
    'SELECT preset_key FROM contact_segments WHERE business_id = $1 ORDER BY preset_key',
    [business],
  );
  expect(rows.map((row: { preset_key: string }) => row.preset_key)).toEqual([
    'inactive_60_days',
    'meta_leads_this_month',
    'new_leads_waiting',
    'recent_customers',
  ]);
});

it('keeps touches as they are, and the credit only on customers', async () => {
  await expect(db.query("UPDATE contact_touches SET ref = 'x'")).rejects.toThrow('append-only');
  await expect(
    db.query("UPDATE contacts SET lead_status = 'lost' WHERE id = $1", [customer]),
  ).rejects.toThrow('contacts_customer_touches_check');
});
