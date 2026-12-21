/**
 * Contacts routes (contracts shared/contacts.ts; D19). One function per route; every response is
 * checked against the contract's schema.
 *
 * Permissions are the API's: any member reads; Owner, Admin and Editor create and edit
 * (`drafts.write`); delete and restore need `contacts.delete`; tags and custom fields are managed
 * with `business.settings` (Owner, Admin).
 */
import {
  consentHistorySchema,
  consentRecordSchema,
  contactListSchema,
  contactSchema,
  contactTagListSchema,
  contactTagSchema,
  contactTimelineEventSchema,
  contactTimelineSchema,
  customFieldListSchema,
  customFieldSchema,
  duplicateCountSchema,
  duplicateListSchema,
  duplicateSchema,
  eraseContactResponseSchema,
  type ConsentChannel,
  type ContactSource,
  type CreateContactRequest,
  type CreateCustomFieldRequest,
  type LeadStatus,
  type RecordConsentRequest,
  type SetLeadStatusRequest,
  type UpdateContactRequest,
  type updateCustomFieldRequestSchema,
} from '@marketing-os/contracts';
import { apiRequest, type GetToken, type InputOf } from './client';

export type UpdateCustomFieldRequest = InputOf<typeof updateCustomFieldRequestSchema>;

/** GET …/contacts query: arrays are sent as repeated parameters (`?tag=a&tag=b`). */
export type ContactListQuery = {
  cursor?: string | undefined;
  limit?: number | undefined;
  q?: string | undefined;
  tag?: readonly string[] | undefined;
  source?: readonly ContactSource[] | undefined;
  leadStatus?: readonly LeadStatus[] | undefined;
  city?: string | undefined;
  createdFrom?: string | undefined;
  createdTo?: string | undefined;
};

type PageQuery = { cursor?: string | undefined; limit?: number | undefined };

const contactsPath = (businessId: string) =>
  `/businesses/${encodeURIComponent(businessId)}/contacts`;
const contactPath = (businessId: string, contactId: string) =>
  `${contactsPath(businessId)}/${encodeURIComponent(contactId)}`;

export function createContactsEndpoints(getToken: GetToken) {
  const withSignal = (signal?: AbortSignal) => (signal ? { signal } : {});

  return {
    // ---- Contacts ----
    listContacts: (businessId: string, query: ContactListQuery = {}, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: contactsPath(businessId),
        query,
        schema: contactListSchema,
        ...withSignal(signal),
      }),

    getContact: (businessId: string, contactId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: contactPath(businessId, contactId),
        schema: contactSchema,
        ...withSignal(signal),
      }),

    createContact: (businessId: string, body: CreateContactRequest, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: contactsPath(businessId),
        body,
        schema: contactSchema,
        idempotencyKey,
      }),

    /** Only the changed fields; `null` clears; `tags` replaces the list. */
    updateContact: (businessId: string, contactId: string, body: UpdateContactRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: contactPath(businessId, contactId),
        body,
        schema: contactSchema,
      }),

    /** Soft delete (contacts.delete); restore within 30 days. */
    deleteContact: (businessId: string, contactId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: contactPath(businessId, contactId),
        schema: undefined,
      }),

    restoreContact: (businessId: string, contactId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactPath(businessId, contactId)}/restore`,
        schema: contactSchema,
        idempotencyKey,
      }),

    eraseContact: (businessId: string, contactId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactPath(businessId, contactId)}/erase`,
        schema: eraseContactResponseSchema,
        idempotencyKey,
      }),

    setLeadStatus: (businessId: string, contactId: string, body: SetLeadStatusRequest) =>
      apiRequest(getToken, {
        method: 'PUT',
        path: `${contactPath(businessId, contactId)}/lead-status`,
        body,
        schema: contactSchema,
      }),

    // ---- Timeline, notes, consent ----
    getContactTimeline: (
      businessId: string,
      contactId: string,
      query: PageQuery = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactPath(businessId, contactId)}/timeline`,
        query,
        schema: contactTimelineSchema,
        ...withSignal(signal),
      }),

    addContactNote: (businessId: string, contactId: string, text: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactPath(businessId, contactId)}/notes`,
        body: { text },
        schema: contactTimelineEventSchema,
        idempotencyKey,
      }),

    getContactConsents: (
      businessId: string,
      contactId: string,
      query: PageQuery & { channel?: ConsentChannel | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactPath(businessId, contactId)}/consents`,
        query,
        schema: consentHistorySchema,
        ...withSignal(signal),
      }),

    /** Consent or a withdrawal recorded by hand (`source: manual`), with the wording. */
    recordContactConsent: (
      businessId: string,
      contactId: string,
      body: RecordConsentRequest,
      idempotencyKey: string,
    ) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactPath(businessId, contactId)}/consents`,
        body,
        schema: consentRecordSchema,
        idempotencyKey,
      }),

    // ---- Tags ----
    listContactTags: (
      businessId: string,
      query: PageQuery & { q?: string | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/tags`,
        query,
        schema: contactTagListSchema,
        ...withSignal(signal),
      }),

    renameContactTag: (businessId: string, tagId: string, name: string) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: `${contactsPath(businessId)}/tags/${encodeURIComponent(tagId)}`,
        body: { name },
        schema: contactTagSchema,
      }),

    deleteContactTag: (businessId: string, tagId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${contactsPath(businessId)}/tags/${encodeURIComponent(tagId)}`,
        schema: undefined,
      }),

    // ---- Custom fields ----
    listCustomFields: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/fields`,
        schema: customFieldListSchema,
        ...withSignal(signal),
      }),

    createCustomField: (businessId: string, body: CreateCustomFieldRequest) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactsPath(businessId)}/fields`,
        body,
        schema: customFieldSchema,
      }),

    updateCustomField: (businessId: string, fieldId: string, body: UpdateCustomFieldRequest) =>
      apiRequest(getToken, {
        method: 'PATCH',
        path: `${contactsPath(businessId)}/fields/${encodeURIComponent(fieldId)}`,
        body,
        schema: customFieldSchema,
      }),

    /** Archives the field: values are kept but hidden. */
    deleteCustomField: (businessId: string, fieldId: string) =>
      apiRequest(getToken, {
        method: 'DELETE',
        path: `${contactsPath(businessId)}/fields/${encodeURIComponent(fieldId)}`,
        schema: undefined,
      }),

    // ---- Duplicates ----
    listDuplicates: (
      businessId: string,
      query: PageQuery & { status?: 'open' | 'dismissed' | undefined } = {},
      signal?: AbortSignal,
    ) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/duplicates`,
        query,
        schema: duplicateListSchema,
        ...withSignal(signal),
      }),

    getDuplicateCount: (businessId: string, signal?: AbortSignal) =>
      apiRequest(getToken, {
        method: 'GET',
        path: `${contactsPath(businessId)}/duplicates/count`,
        schema: duplicateCountSchema,
        ...withSignal(signal),
      }),

    /** "Not a duplicate". */
    dismissDuplicate: (businessId: string, duplicateId: string, idempotencyKey: string) =>
      apiRequest(getToken, {
        method: 'POST',
        path: `${contactsPath(businessId)}/duplicates/${encodeURIComponent(duplicateId)}/dismiss`,
        schema: duplicateSchema,
        idempotencyKey,
      }),
  };
}
