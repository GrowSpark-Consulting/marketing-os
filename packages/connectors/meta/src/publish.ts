/**
 * Creating, switching on and deleting campaigns on Meta (Week 3 plan day 19; D29). Marketing API v27.0,
 * read in Meta's docs on 28 Dec 2026: the create edges `act_{id}/campaigns`, `/adsets`, `/adcreatives` and
 * `/ads` (each answers `{ id, success }`), `status` ("Only ACTIVE and PAUSED are valid during creation"),
 * "Storing ad objects" (DELETE on an object sets it to DELETED; it can still be read by its ID).
 *
 * - `createPausedObject` cannot make anything that runs: it writes `status` itself, always PAUSED.
 * - A create is sent once. When its result is not known (time-out, outage) the caller must look with
 *   `findByReference` before it asks again. Meta's docs describe no filter by name for these lists, so the
 *   names are compared here.
 * - Every call waits in the ad account's own line of the limiter.
 */
import { z } from 'zod';
import { MAX_PAGES, type MetaClient } from './client.js';
import { MetaApiError, type MetaErrorInfo } from './errors.js';

const idString = z
  .union([z.string(), z.number().int()])
  .transform(String)
  .pipe(z.string().regex(/^\d{1,32}$/));

export type AdObjectEdge = 'campaigns' | 'adsets' | 'adcreatives' | 'ads';

/** Where a list is read: the ad account, or the campaign or ad set above. */
export type AdObjectParent = { adAccount: true } | { objectId: string };

/** Meta answered, but not in a way we know: as good as no answer. */
function unclear(httpStatus = 200): MetaApiError {
  const info: MetaErrorInfo = {
    kind: 'unavailable',
    httpStatus,
    code: null,
    subcode: null,
    fbtraceId: null,
    tokenProblem: null,
    retryAfterSeconds: null,
  };
  return new MetaApiError(info);
}

/** Meta's time format, in UTC: `2026-12-30T03:30:00+0000`. */
export const metaTime = (at: Date) => `${at.toISOString().slice(0, 19)}+0000`;

/** Creates one object, paused (a creative has no status of its own). Returns Meta's ID. */
export async function createPausedObject(
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  edge: AdObjectEdge,
  fields: Readonly<Record<string, unknown>>,
): Promise<string> {
  if ('status' in fields) throw new Error('createPausedObject sets the status itself.');
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    params[key] = typeof value === 'string' ? value : JSON.stringify(value);
  }
  if (edge !== 'adcreatives') params.status = 'PAUSED';
  const body = await client.post(token, `act_${adAccountId}/${edge}`, params);
  const parsed = z.object({ id: idString }).safeParse(body);
  if (!parsed.success) throw unclear();
  return parsed.data.id;
}

const PAGE = 100;

/** The object whose name carries `reference`; null: it is not there. Deleted ones are not listed by Meta. */
export async function findByReference(
  client: Pick<MetaClient, 'getAll'>,
  token: string,
  adAccountId: string,
  edge: AdObjectEdge,
  parent: AdObjectParent,
  reference: string,
): Promise<string | null> {
  const owner = 'objectId' in parent ? parent.objectId : `act_${adAccountId}`;
  const items = await client.getAll(token, `${owner}/${edge}`, { fields: 'id,name', limit: PAGE });
  for (const item of items) {
    const parsed = z.object({ id: idString, name: z.string() }).safeParse(item);
    if (parsed.success && parsed.data.name.includes(reference)) return parsed.data.id;
  }
  // The list was cut off: "not found" would be a guess, and a guess could make a second campaign.
  if (items.length >= MAX_PAGES * PAGE) throw unclear();
  return null;
}

const changed = z.object({ success: z.literal(true) });

async function change(
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  objectId: string,
  params: Record<string, string>,
): Promise<void> {
  // The same value twice changes nothing: safe to repeat after a time-out.
  const body = await client.post(token, objectId, params, { retry: true, adAccountId });
  if (!changed.safeParse(body).success) throw unclear();
}

export const setObjectStatus = (
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  objectId: string,
  status: 'ACTIVE' | 'PAUSED',
) => change(client, token, adAccountId, objectId, { status });

export const setAdSetStart = (
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  adSetId: string,
  start: Date,
) => change(client, token, adAccountId, adSetId, { start_time: metaTime(start) });

/** A new budget for a campaign or ad set, in the currency's smallest unit. */
export const setObjectBudget = (
  client: Pick<MetaClient, 'post'>,
  token: string,
  adAccountId: string,
  objectId: string,
  budget: { type: 'daily' | 'lifetime'; amountMinor: number },
) =>
  change(client, token, adAccountId, objectId, {
    [budget.type === 'daily' ? 'daily_budget' : 'lifetime_budget']: String(budget.amountMinor),
  });

export interface ObjectStatus {
  /** What was asked of it: ACTIVE, PAUSED, DELETED, ARCHIVED. */
  status: string;
  /** What it does: also PENDING_REVIEW, DISAPPROVED, WITH_ISSUES, … */
  effectiveStatus: string | null;
}

export async function readObjectStatus(
  client: Pick<MetaClient, 'get'>,
  token: string,
  adAccountId: string,
  objectId: string,
): Promise<ObjectStatus> {
  const body = await client.get(
    token,
    objectId,
    { fields: 'status,effective_status' },
    { adAccountId },
  );
  const parsed = z
    .object({ status: z.string(), effective_status: z.string().nullish() })
    .safeParse(body);
  if (!parsed.success) throw unclear();
  return { status: parsed.data.status, effectiveStatus: parsed.data.effective_status ?? null };
}

const refusedAsInvalid = (error: unknown) =>
  error instanceof MetaApiError && error.kind === 'unknown' && error.info.code === 100;

/** Deletes one object. Already gone (deleted in Ads Manager meanwhile) is as good as deleted. */
export async function deleteObject(
  client: Pick<MetaClient, 'get' | 'delete'>,
  token: string,
  adAccountId: string,
  objectId: string,
): Promise<void> {
  try {
    const body = await client.delete(token, objectId, { adAccountId });
    if (!changed.safeParse(body).success) throw unclear();
  } catch (error) {
    if (!refusedAsInvalid(error)) throw error;
    const now = await readObjectStatus(client, token, adAccountId, objectId).catch(
      (second: unknown) => {
        if (refusedAsInvalid(second)) return null;
        throw second;
      },
    );
    if (now !== null && now.status !== 'DELETED') throw error;
  }
}

/**
 * The targeting saved in an audience of Ads Manager. Meta's docs name no way to give an ad set a saved
 * audience by its ID, so its targeting is copied.
 */
export async function readSavedAudienceTargeting(
  client: Pick<MetaClient, 'get'>,
  token: string,
  adAccountId: string,
  audienceId: string,
): Promise<Record<string, unknown>> {
  const body = await client.get(token, audienceId, { fields: 'targeting' }, { adAccountId });
  const parsed = z.object({ targeting: z.record(z.string(), z.unknown()) }).safeParse(body);
  if (!parsed.success) throw unclear();
  return parsed.data.targeting;
}
