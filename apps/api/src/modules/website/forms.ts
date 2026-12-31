/**
 * Forms of the website module, team routes (Week 4 plan day 27; contracts modules/website/forms.ts; review F1 to F11):
 * list, create, read, change and delete a form, and read its submissions. A form change reaches visitors at the next
 * publish: the snapshot and `site_versions.forms` hold the form as it was then. Changes are written to the activity log
 * with IDs only, never a question or an answer.
 *
 * The route parameter is `:websiteFormId`, so it is not mistaken for a Meta lead form's `:formId` (the URLs are as in the
 * contract: `/forms/{id}`).
 */
import {
  createFormRequestSchema,
  formConsentText,
  formFieldSchema,
  formListSchema,
  formSchema,
  formSubmissionListSchema,
  FORM_LIMITS,
  FORM_SPAM_REASONS,
  paginationQuerySchema,
  publishedFormSchema,
  sectionContentSchema,
  updateFormRequestSchema,
  type ConsentChannel,
  type Form,
  type FormField,
  type FormSubmission,
} from '@marketing-os/contracts';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  getContext,
  recordActivity,
} from '@marketing-os/core';
import { runSerializable, type TenantTransaction } from '@marketing-os/db';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { parseInput, sendJson, sendNoContent } from '../../http.js';

const idParam = z.uuid();
type Db = Pick<
  TenantTransaction,
  | 'form'
  | 'formSubmission'
  | 'sitePage'
  | 'site'
  | 'siteVersion'
  | 'business'
  | 'contactCustomField'
>;

interface FormRow {
  id: string;
  name: string;
  fields: unknown;
  consentChannels: string[];
  submitLabel: string;
  successMessage: string;
  continueWhatsappMessage: string | null;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

const formEntity = (id: string) => ({ type: 'form', id });

/** The pages that show a form: the draft sections of every site, and the live version's forms. */
async function formUses(db: Db, formIds: readonly string[]) {
  const uses = new Map<string, { siteId: string; pageId: string; path: string }[]>();
  for (const id of formIds) uses.set(id, []);
  if (formIds.length === 0) return uses;
  const pages = await db.sitePage.findMany({
    where: { site: { deletedAt: null } },
    select: { id: true, siteId: true, path: true, sections: true },
    orderBy: { id: 'asc' },
  });
  for (const page of pages) {
    const sections = Array.isArray(page.sections) ? page.sections : [];
    const shown = new Set<string>();
    for (const section of sections) {
      const content = sectionContentSchema.safeParse((section as { content?: unknown }).content);
      if (content.success && content.data.type === 'contact_form') shown.add(content.data.formId);
    }
    for (const formId of shown) {
      uses.get(formId)?.push({ siteId: page.siteId, pageId: page.id, path: page.path });
    }
  }
  return uses;
}

/** Forms that a live version of a site shows to visitors: such a form cannot be deleted. */
async function liveFormIds(db: Db): Promise<Set<string>> {
  const sites = await db.site.findMany({
    where: { liveVersionId: { not: null } },
    select: { liveVersionId: true },
  });
  const versionIds = sites.flatMap((s) => (s.liveVersionId === null ? [] : [s.liveVersionId]));
  if (versionIds.length === 0) return new Set();
  const versions = await db.siteVersion.findMany({
    where: { id: { in: versionIds } },
    select: { forms: true },
  });
  const ids = new Set<string>();
  for (const version of versions) {
    const forms = publishedFormSchema.array().safeParse(version.forms);
    if (forms.success) for (const form of forms.data) ids.add(form.id);
  }
  return ids;
}

async function businessName(db: Db): Promise<string> {
  const business = await db.business.findFirst({ select: { name: true } });
  return business?.name ?? '';
}

function toForm(
  row: FormRow,
  name: string,
  usedOn: { siteId: string; pageId: string; path: string }[],
  submissionCount: number,
): Form {
  return {
    id: row.id,
    name: row.name,
    fields: formFieldSchema.array().parse(row.fields),
    consents: row.consentChannels.map((channel) => ({
      channel: channel as ConsentChannel,
      wording: formConsentText(channel as ConsentChannel, name),
    })),
    submitLabel: row.submitLabel,
    successMessage: row.successMessage,
    continueOnWhatsapp:
      row.continueWhatsappMessage === null ? null : { message: row.continueWhatsappMessage },
    version: row.version,
    usedOn,
    submissionCount,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function formViews(db: Db, rows: readonly FormRow[]): Promise<Form[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [name, uses, counts] = await Promise.all([
    businessName(db),
    formUses(db, ids),
    db.formSubmission.groupBy({ by: ['formId'], where: { formId: { in: ids } }, _count: true }),
  ]);
  const countOf = new Map(counts.map((c) => [c.formId, c._count]));
  return rows.map((row) => toForm(row, name, uses.get(row.id) ?? [], countOf.get(row.id) ?? 0));
}

async function formOrNotFound(db: Db, formId: string): Promise<FormRow> {
  const row = await db.form.findFirst({ where: { id: formId, deletedAt: null } });
  if (row === null) throw new NotFoundError();
  return row;
}

/** A custom field must be an active text field of this business; another business's looks like none. */
async function checkCustomFields(db: Db, fields: readonly FormField[]): Promise<void> {
  const wanted = fields.flatMap((f, index) =>
    f.customFieldId === undefined ? [] : [{ index, id: f.customFieldId }],
  );
  if (wanted.length === 0) return;
  const found = await db.contactCustomField.findMany({
    where: { id: { in: wanted.map((w) => w.id) }, archivedAt: null, type: 'text' },
    select: { id: true },
  });
  const ok = new Set(found.map((f) => f.id));
  const missing = wanted.find((w) => !ok.has(w.id));
  if (missing !== undefined) {
    throw new ValidationError('Choose one of your text contact fields.', {
      details: { fields: { [`fields.${missing.index}.customFieldId`]: 'Not found' } },
    });
  }
}

export const listFormsHandler: RequestHandler = async (req, res) => {
  const query = parseInput(paginationQuerySchema, req.query);
  const db = getContext().db;
  const rows = await db.form.findMany({
    where: { deletedAt: null, ...(query.cursor === undefined ? {} : { id: { gt: query.cursor } }) },
    orderBy: { id: 'asc' },
    take: query.limit + 1,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  sendJson(res, formListSchema, {
    data: await formViews(db, page),
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
  });
};

export const createFormHandler: RequestHandler = async (req, res) => {
  const input = parseInput(createFormRequestSchema, req.body);
  const ctx = getContext();
  const form = await runSerializable(ctx.db, async (tx) => {
    const count = await tx.form.count({ where: { deletedAt: null } });
    if (count >= FORM_LIMITS.formsPerBusiness) {
      throw new ConflictError(
        `A business can have at most ${FORM_LIMITS.formsPerBusiness} forms.`,
        {
          details: { reason: 'form_limit_reached' },
        },
      );
    }
    await checkCustomFields(tx, input.fields);
    const row = await tx.form.create({
      data: {
        businessId: ctx.requireBusinessId(),
        name: input.name,
        fields: input.fields,
        consentChannels: input.consentChannels,
        submitLabel: input.submitLabel,
        successMessage: input.successMessage,
        continueWhatsappMessage: input.continueOnWhatsapp?.message ?? null,
        createdByUserId: ctx.userId ?? null,
      },
    });
    await recordActivity(
      'form.created',
      formEntity(row.id),
      null,
      { fields: input.fields.length },
      tx,
    );
    return (await formViews(tx, [row]))[0];
  });
  sendJson(res, formSchema, form as Form, 201);
};

export const getFormHandler: RequestHandler = async (req, res) => {
  const formId = parseInput(idParam, req.params.websiteFormId);
  const db = getContext().db;
  const row = await formOrNotFound(db, formId);
  sendJson(res, formSchema, (await formViews(db, [row]))[0] as Form);
};

const draftChanged = () =>
  new ConflictError('Someone else changed this form. Reload it, then try again.', {
    details: { reason: 'draft_changed' },
  });

export const updateFormHandler: RequestHandler = async (req, res) => {
  const formId = parseInput(idParam, req.params.websiteFormId);
  const input = parseInput(updateFormRequestSchema, req.body);
  const form = await runSerializable(getContext().db, async (tx) => {
    await formOrNotFound(tx, formId);
    if (input.fields !== undefined) await checkCustomFields(tx, input.fields);
    const changed = await tx.form.updateMany({
      where: { id: formId, deletedAt: null, version: input.version },
      data: {
        version: { increment: 1 },
        ...(input.name === undefined ? {} : { name: input.name }),
        ...(input.fields === undefined ? {} : { fields: input.fields }),
        ...(input.consentChannels === undefined ? {} : { consentChannels: input.consentChannels }),
        ...(input.submitLabel === undefined ? {} : { submitLabel: input.submitLabel }),
        ...(input.successMessage === undefined ? {} : { successMessage: input.successMessage }),
        ...(input.continueOnWhatsapp === undefined
          ? {}
          : { continueWhatsappMessage: input.continueOnWhatsapp?.message ?? null }),
      },
    });
    if (changed.count === 0) throw draftChanged();
    const fields = Object.keys(input).filter((key) => key !== 'version');
    await recordActivity('form.updated', formEntity(formId), null, { fields }, tx);
    return (await formViews(tx, [await formOrNotFound(tx, formId)]))[0];
  });
  sendJson(res, formSchema, form as Form);
};

const versionQuerySchema = z.strictObject({ version: z.coerce.number().int().positive() });

export const deleteFormHandler: RequestHandler = async (req, res) => {
  const formId = parseInput(idParam, req.params.websiteFormId);
  await runSerializable(getContext().db, async (tx) => {
    await formOrNotFound(tx, formId);
    // After the lookup: another business's form is 404 whatever the query says.
    const { version } = parseInput(versionQuerySchema, req.query);
    const [uses, live] = await Promise.all([formUses(tx, [formId]), liveFormIds(tx)]);
    if ((uses.get(formId) ?? []).length > 0 || live.has(formId)) {
      throw new ConflictError(
        'This form is on a page or a live site. Remove it from those pages and publish, then delete it.',
        { details: { reason: 'form_in_use' } },
      );
    }
    const deleted = await tx.form.updateMany({
      where: { id: formId, deletedAt: null, version },
      data: { deletedAt: new Date() },
    });
    if (deleted.count === 0) throw draftChanged();
    await recordActivity('form.deleted', formEntity(formId), null, {}, tx);
  });
  sendNoContent(res);
};

const storedUtmSchema = z
  .object({
    source: z.string().nullish(),
    medium: z.string().nullish(),
    campaign: z.string().nullish(),
    content: z.string().nullish(),
    term: z.string().nullish(),
  })
  .catch({});
const storedAnswersSchema = z
  .array(z.object({ fieldId: z.string(), label: z.string(), value: z.string() }))
  .catch([]);
const spamReasonSchema = z.enum(FORM_SPAM_REASONS);

export const listFormSubmissionsHandler: RequestHandler = async (req, res) => {
  const formId = parseInput(idParam, req.params.websiteFormId);
  const db = getContext().db;
  // A deleted form keeps its submissions; another business's form is 404.
  const form = await db.form.findFirst({ where: { id: formId }, select: { id: true } });
  if (form === null) throw new NotFoundError();
  const query = parseInput(paginationQuerySchema, req.query);
  const rows = await db.formSubmission.findMany({
    where: { formId, ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }) },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const hasMore = rows.length > query.limit;
  const page = hasMore ? rows.slice(0, query.limit) : rows;
  const data: FormSubmission[] = page.map((row) => {
    const utm = storedUtmSchema.parse(row.utm);
    const spam = spamReasonSchema.safeParse(row.spamReason);
    return {
      id: row.id,
      formId: row.formId,
      siteId: row.siteId,
      pagePath: row.pagePath,
      answers: storedAnswersSchema.parse(row.answers),
      consents: row.consents as ConsentChannel[],
      outcome: row.outcome,
      contactId: row.contactId,
      spamReason: spam.success ? spam.data : null,
      utm: {
        source: utm.source ?? null,
        medium: utm.medium ?? null,
        campaign: utm.campaign ?? null,
        content: utm.content ?? null,
        term: utm.term ?? null,
      },
      createdAt: row.createdAt.toISOString(),
    };
  });
  sendJson(res, formSubmissionListSchema, {
    data,
    nextCursor: hasMore ? (page.at(-1)?.id ?? null) : null,
  });
};
