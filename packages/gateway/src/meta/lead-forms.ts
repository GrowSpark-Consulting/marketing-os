/**
 * Meta instant forms and the Page lead subscription (Week 3 plan day 16; V1 plan 3.1 steps 4 and 6;
 * D23 "Day 16 results"). Contract: packages/contracts/src/shared/lead-forms.ts. Works on the business
 * of the current request; the API routes check the role first (route registry).
 *
 * - Forms are created on the Page through Meta with the Page token from the vault, then recorded in
 *   lead_forms. Consent checkboxes are optional, one per channel, with the exact wording kept for the
 *   consent proof.
 * - Subscribing a Page first claims it for this business through the narrow store (one business
 *   per Page on a deployment; 409 `page_already_linked`), then asks Meta. Meta refusing leaves the
 *   Page `failed` with a reason; Meta being down leaves it as it was (503, retry).
 */
import {
  LEAD_FORM_DEFAULT_CONSENT_INTRO,
  LEAD_FORM_STATUSES,
  type CreateLeadFormRequest,
  type ConnectedAsset as ConnectedAssetView,
  type LeadForm as LeadFormView,
  type LeadFormQuestion,
} from '@marketing-os/contracts';
import {
  createLeadForm,
  META_STANDARD_QUESTION_TYPES,
  MetaApiError,
  readPageLeadForms,
  subscribePageToLeads,
  type LeadFormNode,
  type MetaClient,
  type MetaFormQuestion,
} from '@marketing-os/connector-meta';
import {
  ConflictError,
  getContext,
  NotFoundError,
  readStoredBrainFields,
  recordActivity,
  ServiceUnavailableError,
  ValidationError,
} from '@marketing-os/core';
import type { ConnectedAsset, LeadForm } from '@marketing-os/db';
import type { Vault } from '@marketing-os/vault';
import {
  connectionNotActive,
  metaNotConfigured,
  metaOutage,
  pageLinkedElsewhere,
} from './errors.js';
import type { ForwarderHub } from './forwarder.js';
import { ensureSafetyNet } from './lead-tasks.js';
import {
  CONSENT_KEYS,
  pageTokenOf,
  releaseLeadPagesOnMeta,
  toLeadFormViews,
  type StoredConsent,
} from './lead-support.js';
import { toAssetView } from './views.js';

/** The one-business-per-Page claim (packages/db `@marketing-os/db/meta-webhooks`, apps wire it in). */
export interface LeadPageClaims {
  claimLeadPage(input: {
    businessId: string;
    assetId: string;
    pageId: string;
    now: Date;
  }): Promise<'claimed' | 'taken' | 'taken_elsewhere' | 'missing'>;
}

export interface LeadFormsOptions {
  /** Null on a server without the vault: reads work, anything that needs Meta answers 503. */
  vault: Vault | null;
  meta: MetaClient | null;
  /** Without it, subscribing answers 503 meta_not_configured. */
  claims?: LeadPageClaims;
  /** Day 22: on a spoke of a shared Meta app, the hub that knows which deployment has a Page. */
  hub?: ForwarderHub;
  now?: () => Date;
}

export interface LeadFormListQuery {
  cursor?: string | undefined;
  limit: number;
  pageId?: string | undefined;
  origin?: 'marketing_os' | 'meta' | undefined;
}

export interface LeadForms {
  list(query: LeadFormListQuery): Promise<{ data: LeadFormView[]; nextCursor: string | null }>;
  get(formId: string): Promise<LeadFormView>;
  create(input: CreateLeadFormRequest): Promise<LeadFormView>;
  /** Reads the forms already on the Page into our list. */
  refresh(pageAssetId: string): Promise<{ data: LeadFormView[]; nextCursor: null }>;
  subscribePage(assetId: string): Promise<ConnectedAssetView>;
  unsubscribePage(assetId: string): Promise<ConnectedAssetView>;
}

function pageAlreadyLinked(): ConflictError {
  return new ConflictError(
    'This Facebook Page already sends its leads to another business in Marketing OS. Turn leads off for this Page there first.',
    { details: { reason: 'page_already_linked' } },
  );
}

function pageNotSelected(): ConflictError {
  return new ConflictError('Choose this Facebook Page in Connected Accounts first.', {
    details: { reason: 'page_not_selected' },
  });
}

function pageTokenMissing(): ConflictError {
  return new ConflictError(
    'Marketing OS has no access to this Facebook Page yet. Refresh the accounts in Connected Accounts, then try again.',
    { details: { reason: 'page_token_missing' } },
  );
}

function issue(path: string, code: string, message: string): ValidationError {
  return new ValidationError('The form is invalid.', {
    details: { issues: [{ path, code, message }] },
  });
}

/** Meta's error on a form or subscription, in our words (never Meta's text). */
function failureOf(error: MetaApiError): 'permission_missing' | 'meta_error' {
  return error.kind === 'permission_missing' || error.kind === 'token_expired'
    ? 'permission_missing'
    : 'meta_error';
}

/** Our standard question types for Meta's (forms found on the Page). */
const FROM_META: Readonly<Record<string, LeadFormQuestion['type']>> = {
  FULL_NAME: 'full_name',
  PHONE: 'phone',
  EMAIL: 'email',
  CITY: 'city',
};
const FIELD_OF: Readonly<Record<string, LeadFormQuestion['contactField']>> = {
  full_name: 'name',
  phone: 'phone',
  email: 'email',
  city: 'city',
};

/** A form found on Meta: its questions in our shape (custom ones go to the timeline only). */
function questionsFromMeta(node: LeadFormNode): LeadFormQuestion[] {
  return (node.questions ?? []).map((q, i) => {
    const type = FROM_META[q.type.toUpperCase()] ?? 'custom';
    const options = (q.options ?? [])
      .map((o) => o.value ?? o.key ?? '')
      .filter((o) => o !== '')
      .slice(0, 50);
    return {
      key: (q.key ?? (type === 'custom' ? `question_${String(i + 1)}` : type)).slice(0, 100),
      type,
      label: type === 'custom' ? (q.label ?? q.type).slice(0, 200) : null,
      options: type === 'custom' && options.length > 0 ? options : null,
      contactField: FIELD_OF[type] ?? 'timeline',
      customFieldId: null,
    };
  });
}

/** Meta's form status in our list (contracts LEAD_FORM_STATUSES; the table checks it), else `unknown`. */
function metaStatus(status: string | undefined): LeadFormView['status'] {
  const lower = (status ?? 'active').toLowerCase();
  return (LEAD_FORM_STATUSES as readonly string[]).includes(lower)
    ? (lower as LeadFormView['status'])
    : 'unknown';
}

export function createLeadForms(options: LeadFormsOptions): LeadForms {
  const { vault, meta, hub } = options;
  const now = options.now ?? (() => new Date());
  const db = () => getContext().db;

  async function usableConnection() {
    const connection = await db().connectedAccount.findFirst({ where: { provider: 'meta' } });
    if (
      connection === null ||
      (connection.status !== 'active' && connection.status !== 'expiring')
    ) {
      throw connectionNotActive();
    }
    return connection;
  }

  /** A Page asset of this business (404 otherwise: another business's asset is "not found"). */
  async function pageAsset(assetId: string): Promise<ConnectedAsset> {
    const row = await db().connectedAsset.findFirst({ where: { id: assetId, kind: 'page' } });
    if (row === null) throw new NotFoundError();
    return row;
  }

  /** A Page named in a body: unknown is a 400 on `path`; it must be selected and usable. */
  async function bodyPage(assetId: string, path: string): Promise<ConnectedAsset> {
    const row = await db().connectedAsset.findFirst({ where: { id: assetId, kind: 'page' } });
    if (row === null) throw issue(path, 'unknown_asset', 'Unknown Facebook Page.');
    if (!row.selected || row.problems.length > 0) throw pageNotSelected();
    return row;
  }

  /** The Business Brain's accepted privacy policy page (never a draft); null when there is none. */
  async function brainPrivacyPolicy(): Promise<string | null> {
    const brain = await db().businessBrain.findFirst({ select: { fields: true } });
    const value = readStoredBrainFields(brain?.fields)['links.privacyPolicy']?.value;
    return typeof value === 'string' ? value : null;
  }

  async function tokenFor(page: ConnectedAsset): Promise<string> {
    const token = await pageTokenOf(vault, page.externalId);
    if (token === null) throw pageTokenMissing();
    return token;
  }

  function metaError(error: unknown, form: boolean): unknown {
    if (!(error instanceof MetaApiError)) return error;
    const outage = metaOutage(error);
    if (outage !== null) return outage;
    if (error.kind === 'permission_missing' || error.kind === 'token_expired') {
      return new ConflictError(
        'Facebook refused: Marketing OS is missing a permission or a role on this Page. Reconnect Facebook, then try again.',
        {
          details: { reason: 'meta_permission_missing', missingPermissions: ['leads_retrieval'] },
          cause: error,
        },
      );
    }
    return form
      ? new ValidationError('Facebook did not accept this form. Check the questions and links.', {
          details: {
            issues: [
              {
                path: 'questions',
                code: 'meta_rejected_form',
                message: 'Facebook did not accept this form.',
              },
            ],
          },
          cause: error,
        })
      : new ServiceUnavailableError('Facebook did not answer as expected. Try again shortly.', {
          details: { reason: 'meta_unavailable' },
          cause: error,
        });
  }

  async function setStatus(
    page: ConnectedAsset,
    status: 'not_subscribed' | 'subscribed' | 'failed',
    failure: string | null,
    cause: string,
  ) {
    const at = now();
    return db().$transaction(async (tx) => {
      const row = await tx.connectedAsset.update({
        where: { id: page.id },
        data: { leadWebhookStatus: status, leadWebhookFailure: failure, leadWebhookChangedAt: at },
      });
      await recordActivity(
        'meta.lead_webhook_changed',
        { type: 'connected_asset', id: page.id },
        null,
        {
          pageExternalId: page.externalId,
          status,
          ...(failure === null ? {} : { failure }),
          cause,
        },
        tx,
      );
      if (status === 'subscribed') await ensureSafetyNet(tx, at);
      return row;
    });
  }

  return {
    async list(query) {
      let pageExternalId: string | undefined;
      if (query.pageId !== undefined) {
        const page = await db().connectedAsset.findFirst({
          where: { id: query.pageId, kind: 'page' },
          select: { externalId: true },
        });
        if (page === null) return { data: [], nextCursor: null };
        pageExternalId = page.externalId;
      }
      const rows = await db().leadForm.findMany({
        where: {
          ...(pageExternalId === undefined ? {} : { pageExternalId }),
          ...(query.origin === undefined ? {} : { origin: query.origin }),
          ...(query.cursor === undefined ? {} : { id: { lt: query.cursor } }),
        },
        orderBy: { id: 'desc' },
        take: query.limit + 1,
      });
      const page = rows.slice(0, query.limit);
      return {
        data: await toLeadFormViews(page),
        nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
      };
    },

    async get(formId) {
      const row = await db().leadForm.findFirst({ where: { id: formId } });
      if (row === null) throw new NotFoundError();
      const [view] = await toLeadFormViews([row]);
      if (view === undefined) throw new NotFoundError();
      return view;
    },

    async create(input) {
      if (meta === null) throw metaNotConfigured();
      await usableConnection();
      const page = await bodyPage(input.pageId, 'pageId');

      // Custom questions mapped to a custom field: an active text field of this business.
      const fieldIds = input.questions.flatMap((q) =>
        q.type === 'custom' && q.customFieldId !== undefined ? [q.customFieldId] : [],
      );
      const textFields = new Set(
        (
          await db().contactCustomField.findMany({
            where: { id: { in: fieldIds }, archivedAt: null, type: 'text' },
            select: { id: true },
          })
        ).map((f) => f.id),
      );
      input.questions.forEach((q, i) => {
        if (
          q.type === 'custom' &&
          q.customFieldId !== undefined &&
          !textFields.has(q.customFieldId)
        ) {
          throw issue(
            `questions.${String(i)}.customFieldId`,
            'unknown_custom_field',
            'Choose an active text field.',
          );
        }
      });

      // The request's privacy policy, else the one accepted in the Business Brain (day 17).
      const privacyUrl = input.privacyPolicy?.url ?? (await brainPrivacyPolicy());
      if (privacyUrl === null) {
        throw issue(
          'privacyPolicy',
          'privacy_policy_required',
          'Add the link to your privacy policy page. Facebook requires one on every form.',
        );
      }

      const questions: LeadFormQuestion[] = [];
      const metaQuestions: MetaFormQuestion[] = [];
      let custom = 0;
      for (const q of input.questions) {
        if (q.type === 'custom') {
          custom += 1;
          const key = `question_${String(custom)}`;
          questions.push({
            key,
            type: 'custom',
            label: q.label,
            options: q.options ?? null,
            contactField: q.customFieldId === undefined ? 'timeline' : 'custom_field',
            customFieldId: q.customFieldId ?? null,
          });
          metaQuestions.push({
            type: 'CUSTOM',
            key,
            label: q.label,
            ...(q.options === undefined
              ? {}
              : {
                  options: q.options.map((value, i) => ({ value, key: `${key}_${String(i + 1)}` })),
                }),
          });
        } else {
          questions.push({
            key: q.type,
            type: q.type,
            label: null,
            options: null,
            contactField: FIELD_OF[q.type] ?? 'timeline',
            customFieldId: null,
          });
          metaQuestions.push({ type: META_STANDARD_QUESTION_TYPES[q.type], key: q.type });
        }
      }

      const consent: StoredConsent | null =
        input.consent === undefined
          ? null
          : {
              intro: input.consent.intro ?? LEAD_FORM_DEFAULT_CONSENT_INTRO,
              whatsapp:
                input.consent.whatsapp === undefined
                  ? null
                  : { text: input.consent.whatsapp.text, key: CONSENT_KEYS.whatsapp },
              email:
                input.consent.email === undefined
                  ? null
                  : { text: input.consent.email.text, key: CONSENT_KEYS.email },
            };
      const privacyPolicy = {
        url: privacyUrl,
        linkText: input.privacyPolicy?.linkText ?? 'Privacy policy',
      };
      const thankYou = {
        title: input.thankYou.title,
        body: input.thankYou.body ?? null,
        button: input.thankYou.button,
        buttonText: input.thankYou.buttonText ?? null,
        websiteUrl: input.thankYou.websiteUrl ?? null,
        phone: input.thankYou.phone ?? null,
      };

      const token = await tokenFor(page);
      let created: { id: string };
      try {
        created = await createLeadForm(meta, token, page.externalId, {
          name: input.name,
          locale: input.locale.toUpperCase(),
          questions: metaQuestions,
          privacyPolicy,
          thankYou: {
            title: thankYou.title,
            ...(thankYou.body === null ? {} : { body: thankYou.body }),
            buttonType:
              thankYou.button === 'view_website'
                ? 'VIEW_WEBSITE'
                : thankYou.button === 'call_business'
                  ? 'CALL_BUSINESS'
                  : 'NONE',
            ...(thankYou.buttonText === null ? {} : { buttonText: thankYou.buttonText }),
            ...(thankYou.websiteUrl === null ? {} : { websiteUrl: thankYou.websiteUrl }),
            ...(thankYou.phone === null ? {} : { businessPhoneNumber: thankYou.phone }),
          },
          ...(consent === null
            ? {}
            : {
                consent: {
                  body: consent.intro,
                  checkboxes: [consent.whatsapp, consent.email]
                    .filter((c): c is { text: string; key: string } => c !== null)
                    .map((c) => ({ key: c.key, text: c.text })),
                },
              }),
        });
      } catch (error) {
        throw metaError(error, true);
      }

      const ctx = getContext();
      const row = await ctx.db.$transaction(async (tx) => {
        const form = await tx.leadForm.upsert({
          where: {
            businessId_metaFormId: { businessId: ctx.requireBusinessId(), metaFormId: created.id },
          },
          create: {
            businessId: ctx.requireBusinessId(),
            metaFormId: created.id,
            pageExternalId: page.externalId,
            name: input.name,
            status: 'active',
            origin: 'marketing_os',
            locale: input.locale,
            questions,
            ...(consent === null ? {} : { consent }),
            privacyPolicy,
            thankYou,
            createdByType: ctx.actorType,
            createdByUserId: ctx.userId ?? null,
          },
          update: {},
        });
        await recordActivity(
          'meta.lead_form_created',
          { type: 'lead_form', id: form.id },
          null,
          {
            metaFormId: created.id,
            pageExternalId: page.externalId,
            questionTypes: questions.map((q) => q.type),
            consentChannels: [
              ...(consent?.whatsapp === null || consent === null ? [] : ['whatsapp']),
              ...(consent?.email === null || consent === null ? [] : ['email']),
            ],
          },
          tx,
        );
        return form;
      });
      const [view] = await toLeadFormViews([row]);
      if (view === undefined) throw new NotFoundError();
      return view;
    },

    async refresh(pageAssetId) {
      if (meta === null) throw metaNotConfigured();
      await usableConnection();
      const page = await bodyPage(pageAssetId, 'pageId');
      const token = await tokenFor(page);
      let nodes: LeadFormNode[];
      try {
        nodes = await readPageLeadForms(meta, token, page.externalId);
      } catch (error) {
        throw metaError(error, false);
      }
      const ctx = getContext();
      const businessId = ctx.requireBusinessId();
      await ctx.db.$transaction(async (tx) => {
        const known = new Set(
          (
            await tx.leadForm.findMany({
              where: { metaFormId: { in: nodes.map((n) => n.id) } },
              select: { metaFormId: true },
            })
          ).map((f) => f.metaFormId),
        );
        let added = 0;
        for (const node of nodes) {
          const name = (node.name ?? `Form ${node.id}`).slice(0, 200);
          if (known.has(node.id)) {
            // Ours keep their own questions and consent; Meta's name and status are the truth.
            await tx.leadForm.updateMany({
              where: { metaFormId: node.id },
              data: { name, status: metaStatus(node.status) },
            });
            continue;
          }
          added += 1;
          await tx.leadForm.create({
            data: {
              businessId,
              metaFormId: node.id,
              pageExternalId: page.externalId,
              name,
              status: metaStatus(node.status),
              origin: 'meta',
              locale:
                node.locale
                  ?.replace(
                    /^([a-z]{2})_([a-z]{2})$/i,
                    (_m, l: string, r: string) => `${l.toLowerCase()}_${r.toUpperCase()}`,
                  )
                  .slice(0, 8) ?? null,
              questions: questionsFromMeta(node),
              createdByType: ctx.actorType,
              createdByUserId: ctx.userId ?? null,
            },
          });
        }
        await recordActivity(
          'meta.lead_forms_refreshed',
          { type: 'connected_asset', id: page.id },
          null,
          { pageExternalId: page.externalId, found: nodes.length, added },
          tx,
        );
      });
      const rows = await db().leadForm.findMany({
        where: { pageExternalId: page.externalId },
        orderBy: { id: 'desc' },
        take: 100,
      });
      return { data: await toLeadFormViews(rows), nextCursor: null };
    },

    async subscribePage(assetId) {
      const page = await pageAsset(assetId);
      if (meta === null || options.claims === undefined) throw metaNotConfigured();
      await usableConnection();
      if (!page.selected || page.problems.length > 0) throw pageNotSelected();
      if (page.leadWebhookStatus === 'subscribed') return toAssetView(page);
      const token = await pageTokenOf(vault, page.externalId);
      if (token === null) {
        return toAssetView(await setStatus(page, 'failed', 'page_token_missing', 'subscribe'));
      }
      const claim = await options.claims.claimLeadPage({
        businessId: getContext().requireBusinessId(),
        assetId: page.id,
        pageId: page.externalId,
        now: now(),
      });
      if (claim === 'taken') throw pageAlreadyLinked();
      if (claim === 'taken_elsewhere') throw pageLinkedElsewhere();
      if (claim === 'missing') throw new NotFoundError();
      const asItWas = () =>
        db().connectedAsset.update({
          where: { id: page.id },
          data: {
            leadWebhookStatus: page.leadWebhookStatus,
            leadWebhookFailure: page.leadWebhookFailure,
            leadWebhookChangedAt: page.leadWebhookChangedAt,
          },
        });
      if (hub !== undefined) {
        // Here first, so that no other business here has the Page; then across the deployments.
        const there = await hub.claimPage(page.externalId).catch(async (error: unknown) => {
          await asItWas();
          throw error;
        });
        if (there === 'taken') {
          await asItWas();
          throw pageLinkedElsewhere();
        }
      }
      // Claimed (`subscribed`); now Meta. On refusal: `failed`; on an outage: back as it was.
      const failed = async (failure: 'permission_missing' | 'meta_error') => {
        const row = await setStatus(page, 'failed', failure, 'subscribe');
        await hub?.releasePages([page.externalId]);
        return toAssetView(row);
      };
      try {
        const ok = await subscribePageToLeads(meta, token, page.externalId);
        if (!ok) return await failed('meta_error');
      } catch (error) {
        if (!(error instanceof MetaApiError)) throw error;
        const outage = metaOutage(error);
        if (outage !== null) {
          await asItWas();
          await hub?.releasePages([page.externalId]);
          throw outage;
        }
        return failed(failureOf(error));
      }
      return toAssetView(await setStatus(page, 'subscribed', null, 'subscribe'));
    },

    async unsubscribePage(assetId) {
      const page = await pageAsset(assetId);
      if (page.leadWebhookStatus === 'not_subscribed') return toAssetView(page);
      if (page.leadWebhookStatus === 'subscribed')
        await releaseLeadPagesOnMeta(meta, [page.externalId], hub);
      return toAssetView(await setStatus(page, 'not_subscribed', null, 'unsubscribe'));
    },
  };
}

export type { LeadForm };
