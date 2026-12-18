/**
 * Shared helpers of the day 9 Brain jobs: found-item and source-text rows, and the business facts
 * (country, currency) the jobs read. Everything goes through the job's tenant client (`ctx.db`).
 */
import { createHash } from 'node:crypto';
import type { FoundCandidate } from '@marketing-os/ai';
import { getContext } from '@marketing-os/core';
import type { TenantClient } from '@marketing-os/db';

/** A JSON column value as Prisma takes it (values were validated by their schemas). */
export type JsonInput = Parameters<TenantClient['brainFoundItem']['create']>[0]['data']['value'];

export type BrainParent = { scanId: string } | { brochureId: string };

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** brain_found_items rows for `candidates`, in order from `startPosition`. */
export function foundItemRows(
  parent: BrainParent,
  candidates: readonly FoundCandidate[],
  sourceUrl: string | null,
  startPosition: number,
) {
  const businessId = getContext().requireBusinessId();
  return candidates.map((item, index) => ({
    businessId,
    ...parent,
    groupId: item.group,
    targetType: item.target.type,
    targetKey: item.target.type === 'field' ? item.target.key : item.target.kind,
    label: item.label,
    value: item.value as JsonInput,
    confidence: item.confidence,
    sourceUrl,
    position: startPosition + index,
  }));
}

/** The business's country and currency (phones, prices). */
export async function businessLocale(): Promise<{ country: string; currency: string }> {
  const business = await getContext().db.business.findFirst({
    select: { country: true, currency: true },
  });
  return { country: business?.country ?? 'IN', currency: business?.currency ?? 'INR' };
}
