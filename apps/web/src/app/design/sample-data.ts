import type { BadgeTone } from '@/components/ui';

/**
 * Sample rows for the /design table preview only. Shaped like the API conventions
 * (CLAUDE.md): money as { amountMinor, currency }, dates as ISO 8601 strings in UTC.
 */

export type SampleCampaign = {
  id: string;
  name: string;
  status: 'active' | 'waiting_for_approval' | 'paused' | 'draft' | 'failed';
  leads: number;
  spend: { amountMinor: number; currency: string };
  updatedAt: string;
};

export const SAMPLE_CAMPAIGNS: SampleCampaign[] = [
  {
    id: '0193f0a2-7c1e-7a10-9b1e-1a2b3c4d5e01',
    name: 'Diwali offer: Chennai home owners',
    status: 'active',
    leads: 128,
    spend: { amountMinor: 4_250_000, currency: 'INR' },
    updatedAt: '2026-12-15T09:30:00Z',
  },
  {
    id: '0193f0a2-7c1e-7a10-9b1e-1a2b3c4d5e02',
    name: 'Free website audit: Coimbatore',
    status: 'waiting_for_approval',
    leads: 0,
    spend: { amountMinor: 0, currency: 'INR' },
    updatedAt: '2026-12-16T04:05:00Z',
  },
  {
    id: '0193f0a2-7c1e-7a10-9b1e-1a2b3c4d5e03',
    name: 'Year-end retargeting: website visitors',
    status: 'paused',
    leads: 46,
    spend: { amountMinor: 1_180_050, currency: 'INR' },
    updatedAt: '2026-12-11T12:00:00Z',
  },
  {
    id: '0193f0a2-7c1e-7a10-9b1e-1a2b3c4d5e04',
    name: 'New clinic launch: Bengaluru',
    status: 'draft',
    leads: 0,
    spend: { amountMinor: 0, currency: 'INR' },
    updatedAt: '2026-12-14T18:45:00Z',
  },
  {
    id: '0193f0a2-7c1e-7a10-9b1e-1a2b3c4d5e05',
    name: 'Weekend workshop sign-ups',
    status: 'failed',
    leads: 3,
    spend: { amountMinor: 95_000, currency: 'INR' },
    updatedAt: '2026-12-13T07:20:00Z',
  },
];

export const STATUS_BADGE: Record<SampleCampaign['status'], { label: string; tone: BadgeTone }> = {
  active: { label: 'Active', tone: 'success' },
  waiting_for_approval: { label: 'Waiting for approval', tone: 'warning' },
  paused: { label: 'Paused', tone: 'neutral' },
  draft: { label: 'Draft', tone: 'neutral' },
  failed: { label: 'Publish failed', tone: 'danger' },
};

/** 150000 + INR → ₹1,500.00 (minor units, never floats in data; CLAUDE.md rule 16). */
export function formatMoney({ amountMinor, currency }: SampleCampaign['spend']): string {
  const format = new Intl.NumberFormat('en-IN', { style: 'currency', currency });
  const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return format.format(amountMinor / 10 ** digits);
}

/** Shown in the business's timezone (default Asia/Kolkata; CLAUDE.md rule 15). */
export function formatDate(iso: string, timeZone = 'Asia/Kolkata'): string {
  return new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeZone }).format(new Date(iso));
}
