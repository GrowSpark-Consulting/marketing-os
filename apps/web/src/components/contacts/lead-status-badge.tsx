import { Badge, type BadgeTone } from '@/components/ui/badge';
import { LEAD_STATUS_LABELS, type LeadStatus } from './contact-model';

const TONES: Record<LeadStatus, BadgeTone> = {
  new: 'brand',
  contacted: 'neutral',
  customer: 'success',
  lost: 'danger',
};

/** The lead status as a badge; the text names the status, so colour is never the only signal. */
export function LeadStatusBadge({ status }: { status: LeadStatus }) {
  return <Badge tone={TONES[status]}>{LEAD_STATUS_LABELS[status]}</Badge>;
}
