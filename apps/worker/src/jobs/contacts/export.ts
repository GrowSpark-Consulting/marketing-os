/**
 * Handlers of `contacts.export_run` and `contacts.export_cleanup` (packages/queue jobs/contacts-io.ts;
 * Week 2 plan day 12; V1 plan 9.2; D19, D24).
 *
 * Run: the contacts matching the export's filters (the same filters as the contact list, through
 * contactFilterConditions; the "Leads" preset is lead status new or contacted, D19), newest first, in
 * pages of 1,000, to one CSV in the private bucket (`businesses/{businessId}/exports/{id}/contacts.csv`).
 * Columns: CONTACT_EXPORT_COLUMNS, then one per active custom field (header = its label; a choice is
 * written as its label). Dates in the business's timezone; the customer value in major units with
 * the currency's decimals. UTF-8 with BOM; formula cells neutralised (core csv.ts). More than
 * CONTACT_EXPORT_MAX_ROWS rows fails as `too_many_rows`. The file is kept 24 hours; the clean-up job
 * is scheduled for then (Module 6 Scheduled Tasks).
 */
import {
  CONTACT_EXPORT_COLUMNS,
  CONTACT_EXPORT_MAX_ROWS,
  contactFiltersSchema,
  type ContactExport as ContactExportResponse,
} from '@marketing-os/contracts';
import { currencyDigits } from '@marketing-os/ai';
import {
  ACTIVE,
  businessFacts,
  choicesOf,
  contactFilterConditions,
  CsvBuilder,
  latestConsentsOf,
  localDateTime,
  majorUnits,
  recordActivity,
  storedValues,
  tagsOf,
  zonedParts,
  type ExecutionContext,
} from '@marketing-os/core';
import type { Contact } from '@marketing-os/db';
import {
  CONTACT_EXPORT_FILE_KEPT_MS,
  contactExportCleanupJob,
  contactExportRunJob,
  contactFileCleanupJob,
  defineJob,
  scheduleTask,
} from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';

export interface ContactExportDependencies {
  storage: Pick<Storage, 'write' | 'deleteObject'>;
  now?: () => Date;
  /** Tests: a smaller cap. */
  maxRows?: number;
}

const PAGE = 1_000;
const entity = (id: string) => ({ type: 'contact_export', id });

async function failExport(
  ctx: ExecutionContext,
  exportId: string,
  reason: NonNullable<ContactExportResponse['failureReason']>,
  now: Date,
): Promise<void> {
  await ctx.db.$transaction(async (tx) => {
    const updated = await tx.contactExport.updateMany({
      where: { id: exportId, status: { in: ['queued', 'running'] } },
      data: { status: 'failed', failureReason: reason, finishedAt: now, jobId: null },
    });
    if (updated.count > 0) {
      await recordActivity('contacts.export_failed', entity(exportId), null, { reason }, tx);
    }
  });
}

export function contactExportRunHandler(deps: ContactExportDependencies) {
  const now = deps.now ?? (() => new Date());
  const maxRows = deps.maxRows ?? CONTACT_EXPORT_MAX_ROWS;
  return defineJob(
    contactExportRunJob,
    async ({ payload, ctx, willRetry }) => {
      const row = await ctx.db.contactExport.findFirst({ where: { id: payload.exportId } });
      if (row === null || (row.status !== 'queued' && row.status !== 'running')) {
        return { outcome: 'skipped' as const };
      }
      try {
        await ctx.db.contactExport.update({ where: { id: row.id }, data: { status: 'running' } });
        const filters = contactFiltersSchema.parse(row.filters);
        const facts = await businessFacts(ctx.db);
        const where = { ...ACTIVE, AND: contactFilterConditions(filters, facts) };
        const total = await ctx.db.contact.count({ where });
        if (total > maxRows) {
          await failExport(ctx, row.id, 'too_many_rows', now());
          return { outcome: 'failed' as const, reason: 'too_many_rows' };
        }

        const fields = await ctx.db.contactCustomField.findMany({
          where: { archivedAt: null },
          orderBy: [{ position: 'asc' }, { id: 'asc' }],
        });
        const digits = currencyDigits(facts.currency) ?? 2;
        const csv = new CsvBuilder().row([
          ...CONTACT_EXPORT_COLUMNS.map((column) => column.header),
          ...fields.map((field) => field.label),
        ]);
        const when = (date: Date | null | undefined) =>
          date === null || date === undefined ? '' : localDateTime(date, facts.timezone);

        let cursor: string | undefined;
        let count = 0;
        for (;;) {
          const page: Contact[] = await ctx.db.contact.findMany({
            where: { ...where, ...(cursor === undefined ? {} : { id: { lt: cursor } }) },
            orderBy: { id: 'desc' },
            take: PAGE,
          });
          if (page.length === 0) break;
          const ids = page.map((contact) => contact.id);
          const [tags, consents] = await Promise.all([
            tagsOf(ctx.db, ids),
            latestConsentsOf(ctx.db, ids),
          ]);
          for (const contact of page) {
            const consent = consents.get(contact.id);
            const values = storedValues(contact);
            const customer =
              contact.leadStatus === 'customer' && contact.customerValueMinor !== null;
            const cells: Record<(typeof CONTACT_EXPORT_COLUMNS)[number]['key'], string> = {
              name: contact.name ?? '',
              phone: contact.phone ?? '',
              email: contact.email ?? '',
              city: contact.city ?? '',
              source: contact.source,
              leadStatus: contact.leadStatus,
              customerValue: customer ? majorUnits(contact.customerValueMinor ?? 0n, digits) : '',
              currency: customer ? (contact.customerValueCurrency ?? facts.currency) : '',
              tags: (tags.get(contact.id) ?? []).join(', '),
              consentWhatsapp: consent?.whatsapp?.status ?? '',
              consentWhatsappAt: when(consent?.whatsapp?.recordedAt),
              consentEmail: consent?.email?.status ?? '',
              consentEmailAt: when(consent?.email?.recordedAt),
              createdAt: when(contact.createdAt),
            };
            csv.row([
              ...CONTACT_EXPORT_COLUMNS.map((column) => cells[column.key]),
              ...fields.map((field) => {
                const value = values[field.id];
                if (value === undefined) return '';
                if (field.type === 'single_choice') {
                  return choicesOf(field).find((choice) => choice.id === value)?.label ?? '';
                }
                return String(value);
              }),
            ]);
            count += 1;
          }
          cursor = page.at(-1)?.id;
          if (page.length < PAGE) break;
        }

        const key = await deps.storage.write(
          {
            area: 'exports',
            objectId: row.id,
            name: 'contacts.csv',
            contentType: 'text/csv; charset=utf-8',
          },
          csv.toBytes(),
        );
        const finished = now();
        const local = zonedParts(finished.getTime(), facts.timezone);
        const day = `${String(local.year)}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`;
        const leadsOnly =
          filters.leadStatus !== undefined &&
          filters.leadStatus.length > 0 &&
          filters.leadStatus.every((status) => status === 'new' || status === 'contacted');
        const expiresAt = new Date(finished.getTime() + CONTACT_EXPORT_FILE_KEPT_MS);
        await ctx.db.$transaction(async (tx) => {
          await tx.contactExport.update({
            where: { id: row.id },
            data: {
              status: 'completed',
              rowCount: count,
              storageKey: key,
              fileName: `${leadsOnly ? 'leads' : 'contacts'}-${day}.csv`,
              fileExpiresAt: expiresAt,
              finishedAt: finished,
              jobId: null,
            },
          });
          await recordActivity(
            'contacts.export_completed',
            entity(row.id),
            null,
            { rowCount: count },
            tx,
          );
          await scheduleTask(
            tx,
            contactExportCleanupJob,
            {
              businessId: ctx.requireBusinessId(),
              correlationId: payload.correlationId,
              ...(payload.userId === undefined ? {} : { userId: payload.userId }),
              exportId: row.id,
            },
            {
              runAt: expiresAt,
              module: 'contacts',
              title: 'Delete an expired contact export file',
            },
          );
        });
        return { outcome: 'completed' as const, rowCount: count };
      } catch (error) {
        if (!willRetry(error)) await failExport(ctx, row.id, 'export_failed', now());
        throw error;
      }
    },
    ({ payload, ctx }) => failExport(ctx, payload.exportId, 'export_failed', now()),
  );
}

/** The file about one contact (D37). Its ID says nothing, so nothing is looked up. */
export function contactFileCleanupHandler(deps: Pick<ContactExportDependencies, 'storage'>) {
  return defineJob(contactFileCleanupJob, async ({ payload }) => {
    await deps.storage.deleteObject('exports', payload.fileId);
    return { outcome: 'deleted' as const };
  });
}

export function contactExportCleanupHandler(deps: ContactExportDependencies) {
  const now = deps.now ?? (() => new Date());
  return defineJob(contactExportCleanupJob, async ({ payload, ctx }) => {
    const row = await ctx.db.contactExport.findFirst({ where: { id: payload.exportId } });
    if (row === null) return { outcome: 'gone' as const };
    if (row.fileDeletedAt !== null || row.storageKey === null || row.fileExpiresAt === null) {
      return { outcome: 'kept' as const };
    }
    // Scheduled for the expiry; a clock a little ahead is fine, an early run is not.
    if (row.fileExpiresAt.getTime() > now().getTime() + 60_000) return { outcome: 'kept' as const };
    await deps.storage.deleteObject('exports', row.id);
    await ctx.db.contactExport.update({
      where: { id: row.id },
      data: { fileDeletedAt: now(), storageKey: null },
    });
    return { outcome: 'deleted' as const };
  });
}
