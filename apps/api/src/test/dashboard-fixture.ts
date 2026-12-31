/** What the main dashboard's tests share: campaigns with Facebook's numbers, people with touches, and what became of them. */
import { randomInt, randomUUID } from 'node:crypto';
import type { TouchSource } from '@marketing-os/contracts';
import type { TenantClient } from '@marketing-os/db';

export const INDIA = { adAccountExternalId: '501', currency: 'INR', timezone: 'Asia/Kolkata' };
export const NEW_YORK = {
  adAccountExternalId: '502',
  currency: 'USD',
  timezone: 'America/New_York',
};
/** India is 5 h 30 min ahead of UTC. */
export const india = (local: string) => new Date(`${local}:00+05:30`);

export interface AdDay {
  spend?: number;
  reach?: number;
  clicks?: number;
  leads?: number;
}

export function dashboardFixture(businessId: string, db: TenantClient) {
  async function campaign(name: string, account = INDIA, more: object = {}) {
    const draft = await db.campaignDraft.create({
      data: {
        businessId,
        adAccountExternalId: account.adAccountExternalId,
        adAccountName: 'Ads',
        adAccountCurrency: account.currency,
        adAccountTimezone: account.timezone,
        schemaVersion: 1,
        createdByType: 'system',
      },
    });
    const { id } = await db.campaign.create({
      data: {
        businessId,
        draftId: draft.id,
        status: 'active',
        name,
        goal: 'leads',
        leadMethod: 'instant_form',
        ...account,
        adAccountName: `Ads ${account.currency}`,
        budgetMinor: 50_000n,
        budgetType: 'daily',
        budgetLevel: 'campaign',
        requestedByType: 'system',
        metaCampaignId: String(randomInt(1e12, 9e12)),
        ...more,
      },
    });
    /** Facebook's numbers of one day; the ad account has the same again, which must not count twice. */
    const day = async (
      date: string,
      n: AdDay,
      syncedAt = new Date(`${date}T12:00:00Z`),
    ): Promise<void> => {
      await db.adMetricsDaily.createMany({
        data: (['campaign', 'account'] as const).map((level) => ({
          businessId,
          adAccountExternalId: account.adAccountExternalId,
          currency: account.currency,
          level,
          metaObjectId: level === 'campaign' ? id.slice(-12) : account.adAccountExternalId,
          campaignId: level === 'campaign' ? id : null,
          date: new Date(date),
          spendMinor: BigInt(n.spend ?? 0),
          impressions: BigInt(2 * (n.reach ?? 0)),
          reach: BigInt(n.reach ?? 0),
          clicks: BigInt(3 * (n.clicks ?? 0)),
          linkClicks: BigInt(n.clicks ?? 0),
          leads: n.leads ?? 0,
          ctr: 0,
          cpmMinor: 0n,
          frequency: 0,
          syncedAt,
        })),
        skipDuplicates: true,
      });
    };
    return { id, day };
  }

  async function person(touches: [TouchSource, at: string, campaignId?: string][], more = {}) {
    const { id } = await db.contact.create({
      data: {
        businessId,
        phone: `+919${String(randomInt(1e8, 1e9))}`,
        source: 'manual',
        createdByType: 'system',
        ...more,
      },
    });
    const made: string[] = [];
    for (const [source, at, campaignId] of touches) {
      const touch = await db.contactTouch.create({
        data: {
          businessId,
          contactId: id,
          source,
          ref: randomUUID(),
          occurredAt: india(at),
          campaignId: campaignId ?? null,
        },
      });
      made.push(touch.id);
    }
    await db.contact.update({
      where: { id },
      data: { firstTouchId: made[0] ?? null, lastTouchId: made.at(-1) ?? null },
    });

    const changed = async (from: string, to: 'contacted' | 'customer', at: string, sale = {}) => {
      await db.contact.update({ where: { id }, data: { leadStatus: to, ...sale } });
      await db.contactEvent.create({
        data: {
          businessId,
          contactId: id,
          type: 'lead_status.changed',
          data: { from, to },
          occurredAt: india(at),
          actorType: 'system',
        },
      });
    };
    let status = 'new';
    return {
      id,
      async contacted(at: string) {
        await changed(status, 'contacted', at);
        status = 'contacted';
      },
      async bought(at: string, amount?: [minor: number, currency: string]) {
        await changed(status, 'customer', at, {
          customerSince: india(at),
          customerValueMinor: amount === undefined ? null : BigInt(amount[0]),
          customerValueCurrency: amount?.[1] ?? null,
          customerFirstTouchId: made[0] ?? null,
          customerLastTouchId: made.at(-1) ?? null,
        });
      },
    };
  }

  /** What a module reported for a day, as the event leaves it. */
  const reported = async (
    module: 'website' | 'messaging' | 'social',
    date: string,
    metric: string,
    value: number,
    currency?: string,
  ): Promise<void> => {
    await db.businessMetricDaily.create({
      data: {
        businessId,
        date: new Date(date),
        module,
        metric,
        currency: currency ?? null,
        series: `${metric}|||${currency ?? ''}`,
        value: BigInt(value),
        asOf: new Date(`${date}T20:00:00Z`),
      },
    });
  };

  return { campaign, person, reported };
}
