/**
 * Who sends the instant reply to a new lead (D44; docs/api/week-7-contract-answers.md): one sender per channel, from the
 * messaging modules. While the list is empty no instant reply is tried; the team is still told about every lead.
 *
 * Developer B: add your sender here, one line per channel.
 */
import type { LeadReplySender } from '@marketing-os/gateway';

export const leadReplySenders: readonly LeadReplySender[] = [];
