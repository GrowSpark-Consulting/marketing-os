import type { RequestHandler } from 'msw';
import { mainDashboardHandlers } from '@/app/b/[businessId]/_dashboard/mock';
import { accountHandlers } from './accounts';
import { activityHandlers } from './activity';
import { aiHandlers } from './ai';
import { approvalHandlers } from './approvals';
import { brainHandlers } from './brain';
import { campaignPublishingHandlers } from './campaign-publishing';
import { campaignHandlers } from './campaigns';
import { connectionHandlers } from './connections';
import { contactImportHandlers } from './contact-imports';
import { contactHandlers } from './contacts';
import { dashboardHandlers } from './dashboard';
import { leadFormHandlers } from './lead-forms';
import { leadResponseHandlers } from './lead-response';
import { mediaHandlers } from './media';
import { metaDashboardHandlers } from './meta-dashboard';
import { notificationHandlers } from './notifications';
import { onboardingHandlers } from './onboarding';
import { spendLimitHandlers } from './spend-limits';
import { websiteHandlers } from './website';
import type { MockGroup } from './config';

/** The handlers of each mock group (one group per contract file in packages/contracts). */
const GROUP_HANDLERS: Record<MockGroup, readonly RequestHandler[]> = {
  accounts: accountHandlers,
  ai: aiHandlers,
  approvals: approvalHandlers,
  notifications: notificationHandlers,
  activity: activityHandlers,
  brain: brainHandlers,
  campaigns: [...campaignHandlers, ...campaignPublishingHandlers],
  connections: [...connectionHandlers, ...spendLimitHandlers],
  'contact-imports': contactImportHandlers,
  contacts: contactHandlers,
  'lead-forms': leadFormHandlers,
  'lead-replies': leadResponseHandlers,
  media: mediaHandlers,
  'meta-dashboard': metaDashboardHandlers,
  onboarding: onboardingHandlers,
  // The summary, and the main dashboard (Week 8): a new business, with nothing to do yet.
  dashboard: [...dashboardHandlers, ...mainDashboardHandlers()],
  website: websiteHandlers,
};

export function handlersFor(groups: readonly MockGroup[]): RequestHandler[] {
  return groups.flatMap((group) => GROUP_HANDLERS[group]);
}
