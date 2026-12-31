'use client';

import { createCampaignsEndpoints } from '@/lib/api/endpoints-campaigns';
import { createContactsEndpoints } from '@/lib/api/endpoints-contacts';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import type { Names } from './model';

/** Newest first; an older campaign than these keeps working in a saved segment, but is not offered. */
const CAMPAIGN_PAGES = 3;

async function pages<T>(
  load: (cursor: string | undefined) => Promise<{ data: T[]; nextCursor: string | null }>,
  most = Number.POSITIVE_INFINITY,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < most; page += 1) {
    const { data, nextCursor } = await load(cursor);
    all.push(...data);
    if (nextCursor === null) break;
    cursor = nextCursor;
  }
  return all;
}

/** The tags, custom fields and campaigns of the business: what the rules of a segment can point at. */
export function useSegmentNames(businessId: string) {
  const contacts = useEndpoints(createContactsEndpoints);
  const campaigns = useEndpoints(createCampaignsEndpoints);
  return useApiData<Names>(`segment-names:${businessId}`, async (signal) => {
    const [tags, fields, ads] = await Promise.all([
      pages((cursor) => contacts.listContactTags(businessId, { cursor, limit: 100 }, signal)),
      contacts.listCustomFields(businessId, signal),
      pages(
        (cursor) => campaigns.listCampaigns(businessId, { cursor, limit: 100 }, signal),
        CAMPAIGN_PAGES,
      ),
    ]);
    return { tags, fields: fields.data, campaigns: ads };
  });
}
