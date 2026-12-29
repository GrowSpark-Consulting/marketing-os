/**
 * A person's data and the proof of consent (D37; contracts shared/contact-rights.ts). `contacts.export`: Owner, Admin.
 *   GET  …/contacts/consent-audit
 *   POST …/contacts/{contactId}/export
 *   POST …/contacts/{contactId}/consents/export
 *
 * A file is about one contact and small, so it is made in the request. It lies in files-temp under an ID of its own, is
 * deleted by a job after an hour (the bucket's rule for `exports/` is the backup), and is logged without personal data.
 */
import { randomUUIDv7 } from 'node:crypto';
import {
  CONSENT_AUDIT_SOURCES,
  CONSENT_CHANNELS,
  consentAuditSchema,
  signedDownloadSchema,
} from '@marketing-os/contracts';
import { businessFacts, getContext, localDay, recordActivity } from '@marketing-os/core';
import type { Contact } from '@marketing-os/db';
import { CONTACT_FILE_KEPT_MS, contactFileCleanupJob, scheduleTask } from '@marketing-os/queue';
import type { RequestHandler } from 'express';
import { sendJson } from '../http.js';
import { consentProofFile, contactDataFile } from '../services/contact-files.js';
import { findActiveContact } from './contacts.js';
import type { RouteDependencies } from './deps.js';

type ContactParams = { contactId: string };

const FILES = {
  data: { name: 'contact-data', build: contactDataFile, logged: 'contact.data_exported' },
  consent: {
    name: 'consent-proof',
    build: consentProofFile,
    logged: 'contact.consent_exported',
  },
} as const satisfies Record<
  string,
  { name: string; build: (contact: Contact) => Promise<Uint8Array>; logged: string }
>;

export function contactFileHandler(
  deps: RouteDependencies,
  file: keyof typeof FILES,
): RequestHandler<ContactParams> {
  const { name, build, logged } = FILES[file];
  return async (req, res) => {
    const ctx = getContext();
    const contact = await findActiveContact(ctx.db, req.params.contactId);
    const { timezone } = await businessFacts(ctx.db);
    const fileId = randomUUIDv7();
    const key = await deps.storage.write(
      {
        area: 'exports',
        objectId: fileId,
        name: `${name}.csv`,
        contentType: 'text/csv; charset=utf-8',
      },
      await build(contact),
    );
    await ctx.db.$transaction(async (tx) => {
      await scheduleTask(
        tx,
        contactFileCleanupJob,
        {
          businessId: ctx.requireBusinessId(),
          correlationId: ctx.correlationId,
          ...(ctx.userId === undefined ? {} : { userId: ctx.userId }),
          fileId,
        },
        {
          runAt: new Date(deps.now().getTime() + CONTACT_FILE_KEPT_MS),
          module: 'contacts',
          title: 'Delete the file about one contact',
          hidden: true,
        },
      );
      await recordActivity(logged, { type: 'contact', id: contact.id }, null, {}, tx);
    });
    // The name says nothing about the person.
    const link = await deps.storage.createDownload(key, {
      fileName: `${name}-${localDay(deps.now(), timezone)}.csv`,
    });
    sendJson(res, signedDownloadSchema, link);
  };
}

export function consentAuditHandler(deps: RouteDependencies): RequestHandler {
  return async (_req, res) => {
    const ctx = getContext();
    const businessId = ctx.requireBusinessId();
    const { timezone } = await businessFacts(ctx.db);
    const [people, records] = await Promise.all([
      deps.consentAudit.people(businessId),
      deps.consentAudit.records(businessId, timezone),
    ]);
    type Entry = { granted: number; withdrawn: number };
    const bySource = CONSENT_CHANNELS.flatMap((channel) =>
      CONSENT_AUDIT_SOURCES.map((source) => ({ channel, source, granted: 0, withdrawn: 0 })),
    );
    const byMonth = new Map<string, (typeof bySource)[number] & { month: string }>();
    for (const { channel, source, status, month, records: count } of records) {
      const total = bySource.find((e) => e.channel === channel && e.source === source);
      const key = `${month} ${channel} ${source}`;
      const entry = byMonth.get(key) ?? { month, channel, source, granted: 0, withdrawn: 0 };
      byMonth.set(key, entry);
      for (const counts of [total, entry] as (Entry | undefined)[]) {
        if (counts !== undefined) counts[status] += count;
      }
    }
    sendJson(res, consentAuditSchema, {
      generatedAt: deps.now().toISOString(),
      timezone,
      contacts: people.contacts,
      channels: CONSENT_CHANNELS.map((channel) => {
        const { granted, withdrawn, reachable } = people[channel];
        const none = people.contacts - granted - withdrawn;
        return { channel, granted, withdrawn, none, reachable };
      }),
      bySource,
      byMonth: [...byMonth.values()],
    });
  };
}
