/**
 * "No leads from <Page> in 24 hours" (day 23, D30): the hourly look at what is already in our database, so a
 * broken form or connection is noticed although nothing failed. It never asks Meta.
 *
 * A Page counts while its leads are turned on and at least one campaign that is running collects leads with one
 * of its instant forms. The time runs from the latest of: the Page's last lead (from any of its forms), the day
 * its leads were turned on, and the moment the campaign that runs longest was switched on, so a new campaign,
 * or one that was paused, gets the full time first.
 *
 * Told once: the notification's key names the last lead, so the next one can only come after another lead.
 */
import { getContext } from '@marketing-os/core';
import { APPROVER_ROLES, notifyRoles } from '../notifications.js';
import {
  DEFAULT_NO_LEADS_ALERT,
  NO_LEADS_ALERT_SETTING,
  noLeadsAlertSchema,
  readSetting,
} from '../settings.js';
import { storedStepsSchema } from './draft-store.js';

const HOUR_MS = 3_600_000;

/** The Pages looked at, and how many of them were told about now. */
export async function checkNoLeads(at: Date): Promise<{ pages: number; alerted: number }> {
  const { db } = getContext();
  const campaigns = await db.campaign.findMany({
    where: { status: 'active', leadMethod: 'instant_form' },
    select: {
      name: true,
      runningSince: true,
      activatedAt: true,
      startsAt: true,
      createdAt: true,
      draft: { select: { steps: true } },
    },
    orderBy: { id: 'asc' },
  });
  const running = campaigns.flatMap((row) => {
    const steps = storedStepsSchema.safeParse(row.draft.steps);
    const formId = steps.success ? steps.data.lead_collection?.data.leadFormId : null;
    const switchedOn = row.runningSince ?? row.activatedAt ?? row.createdAt;
    const since = Math.max(switchedOn.getTime(), row.startsAt?.getTime() ?? 0);
    return formId === null || formId === undefined ? [] : [{ name: row.name, formId, since }];
  });
  if (running.length === 0) return { pages: 0, alerted: 0 };

  const forms = await db.leadForm.findMany({
    where: { id: { in: running.map((c) => c.formId) } },
    select: { id: true, pageExternalId: true },
  });
  const pageOf = new Map(forms.map((form) => [form.id, form.pageExternalId]));
  const pages = await db.connectedAsset.findMany({
    where: {
      kind: 'page',
      externalId: { in: [...new Set(pageOf.values())] },
      leadWebhookStatus: 'subscribed',
    },
    select: { id: true, externalId: true, name: true, leadWebhookChangedAt: true },
  });
  const lastLeads = await db.leadForm.groupBy({
    by: ['pageExternalId'],
    where: { pageExternalId: { in: pages.map((page) => page.externalId) } },
    _max: { lastLeadAt: true },
  });
  const lastLeadOf = new Map(lastLeads.map((row) => [row.pageExternalId, row._max.lastLeadAt]));
  const { hours } =
    (await readSetting(NO_LEADS_ALERT_SETTING, noLeadsAlertSchema)) ?? DEFAULT_NO_LEADS_ALERT;

  let alerted = 0;
  for (const page of pages) {
    const mine = running.filter((c) => pageOf.get(c.formId) === page.externalId);
    const lastLead = lastLeadOf.get(page.externalId) ?? null;
    const quietSince = Math.max(
      Math.min(...mine.map((c) => c.since)),
      lastLead?.getTime() ?? 0,
      page.leadWebhookChangedAt?.getTime() ?? 0,
    );
    if (at.getTime() - quietSince < hours * HOUR_MS) continue;
    const [first] = mine;
    const names =
      mine.length === 1
        ? `The campaign “${first?.name ?? ''}” is running`
        : `${String(mine.length)} campaigns are running`;
    const told = await notifyRoles(APPROVER_ROLES, {
      type: 'leads.none_received',
      title: `No leads from ${page.name.slice(0, 100)} in ${String(hours)} hours — check the form and the connection`,
      body: `${names}, but no lead has arrived. Send yourself a test lead from the form, and check in Settings that Facebook is still connected.`,
      path: '/ads/lead-forms',
      entity: { type: 'connected_asset', id: page.id },
      dedupeKey: `leads.none_received:${page.externalId}:${lastLead?.toISOString() ?? 'never'}`,
    });
    if (told > 0) alerted += 1;
  }
  return { pages: pages.length, alerted };
}
