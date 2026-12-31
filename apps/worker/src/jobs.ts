/**
 * Every job the worker runs, with its dependencies. A job type without a definition here is never
 * processed (its jobs fail as `unknown_job`), so add the definition with the type.
 */
import type { Ai } from '@marketing-os/ai';
import {
  approvalExpireHandler,
  businessDeletionEmailHandler,
  campaignChangeActions,
  createActionRegistry,
  createAdImages,
  createAdVideos,
  createCampaignControl,
  createCampaignDrafts,
  createCampaignPublisher,
  createCampaignSync,
  createGateway,
  createLeadReplies,
  createMetricsRollups,
  type PolicySource,
  createPublishSwitch,
  emailAlertHandler,
  leadAlertConsumer,
  leadFollowUpHandler,
  type LeadReplySender,
  metaBusinessEraser,
  type BusinessEraser,
  metaAdImagesSendHandler,
  metaAdVideoHandler,
  metaAssetsSyncHandler,
  metaCampaignChangeHandler,
  metaCampaignDeleteHandler,
  metaCampaignPauseHandler,
  metaCampaignPublishHandler,
  metaCampaignStartHandler,
  metaCampaignSyncHandlers,
  metaDataDeletionHandler,
  metaLeadProcessHandler,
  metaLeadsCleanupHandler,
  metaLeadsSafetyNetHandler,
  metaTokenHealthHandler,
  scheduledTaskChangeHandler,
  testBroadcastHandler,
  type MetaConnections,
  type MetaLeads,
} from '@marketing-os/gateway';
import type { BrainMemoryStore, MetricsRollupStore } from '@marketing-os/db';
import type { BusinessErasureStore, MaintenanceStore } from '@marketing-os/db/maintenance';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import { createDomainChecks, type VercelDomains } from '@marketing-os/connector-vercel';
import {
  eventHandlers,
  invitationEmailHandler,
  type InvitationEmailDependencies,
} from '@marketing-os/queue';
import { getContext } from '@marketing-os/core';
import {
  assertKeyInBusiness,
  type BusinessFilesStorage,
  type RangeStorage,
  type Storage,
  type SitesPublishedStorage,
} from '@marketing-os/storage';
import type { Vault } from '@marketing-os/vault';
import { businessEraseHandler } from './jobs/business-deletion/erase.js';
import { businessDeletionStopHandler } from './jobs/business-deletion/stop.js';
import { aiTestHandler } from './jobs/ai-test.js';
import { brainChangedHandler } from './jobs/brain-changed.js';
import {
  brainBrochureCleanupHandler,
  brainBrochureExtractHandler,
} from './jobs/brain/brochure-extract.js';
import { brainDraftHandler } from './jobs/brain/draft.js';
import { brainWebsiteScanHandler } from './jobs/brain/website-scan.js';
import { brainWriteHandler } from './jobs/brain/write.js';
import { contactEraseHandler } from './jobs/contacts/erase.js';
import {
  contactExportCleanupHandler,
  contactExportRunHandler,
  contactFileCleanupHandler,
} from './jobs/contacts/export.js';
import {
  contactImportCleanupHandler,
  contactImportPreviewHandler,
  contactImportRunHandler,
} from './jobs/contacts/import.js';
import { mediaCleanupHandler } from './jobs/media/cleanup.js';
import { mediaProcessHandler } from './jobs/media/process.js';
import { siteGenerateHandler } from './jobs/website/generate.js';
import {
  domainCheckHandler,
  domainGoLiveHandler,
  siteHostsHandler,
  siteOfflineHandler,
  websiteBusinessEraser,
} from './jobs/website/domains.js';
import { formPrivacyCleanupHandler } from './jobs/website/forms.js';
import { sitePublishConfigFromEnv, sitePublishHandler } from './jobs/website/publish.js';
import type { MetaCallbackStore } from '@marketing-os/db/meta-callbacks';

export interface WorkerDependencies extends InvitationEmailDependencies {
  ai: Ai;
  /** Search memory of the Business Brain (brain_chunks). */
  brainMemory: BrainMemoryStore;
  /** The safe website reader's fetcher (packages/core/fetch), for the website scan (day 9). */
  fetcher: SafeFetcher;
  /** Object storage (packages/storage): brochures (day 9) and media processing (day 12). */
  storage: Storage & RangeStorage & BusinessFilesStorage;
  /** Published websites and their host map (Week 4 day 24): the website module's publish job. */
  sitesPublished: SitesPublishedStorage;
  /** Customers' domains on the sites Vercel project (Week 4 day 26). Null: no token on this deployment. */
  vercel?: VercelDomains | null;
  /** The maintenance store (day 11): the contact erase job. */
  maintenance: Pick<MaintenanceStore, 'eraseContact'>;
  /** Week 5 (D36): deleting a whole business. */
  businessErasure: BusinessErasureStore;
  vault: Pick<Vault, 'list' | 'revoke'>;
  /** Connect with Facebook (day 13): asset sync and the daily token check. */
  metaConnections: MetaConnections;
  /** Meta's callbacks (day 13): the request's count of businesses left. */
  metaCallbacks: Pick<MetaCallbackStore, 'markBusinessDone'>;
  /** Leads from Meta instant forms (day 16): the lead job, the safety net and the clean-up. */
  metaLeads: MetaLeads;
  /** Week 7 (D44): the messaging modules' senders of the instant reply (lead-reply-senders.ts). */
  leadReplySenders: readonly LeadReplySender[];
  /** META_PUBLISH_ENABLED (day 19, D29): one of the two switches of publishing campaigns. */
  metaPublishEnabled: boolean;
  /** Week 8 (D45): works out the daily numbers of leads and customers. */
  metricsRollup: MetricsRollupStore;
  /** `database.platform`: the approval rules (D39). */
  platform: PolicySource;
}

export function jobDefinitions(deps: WorkerDependencies) {
  // Day 18: images of campaign drafts, read from this business's part of the media storage only.
  const adImages = createAdImages({
    connections: deps.metaConnections,
    readFile: (key) =>
      deps.storage.read(assertKeyInBusiness(key, getContext().requireBusinessId())),
  });
  // Day 22: their videos, passed on to Meta in pieces: a whole video would not fit in the worker's memory.
  const adVideos = createAdVideos({
    connections: deps.metaConnections,
    readRange: (key, start, length) =>
      deps.storage.readRange(
        assertKeyInBusiness(key, getContext().requireBusinessId()),
        start,
        length,
      ),
    files: deps.fetcher,
  });
  // Day 19: publishing campaigns. The only place that creates or switches on anything on Meta.
  const campaignChecks = {
    connections: deps.metaConnections,
    drafts: createCampaignDrafts({ connections: deps.metaConnections, pages: deps.fetcher }),
    switchedOn: createPublishSwitch({ platformEnabled: deps.metaPublishEnabled }),
    aiPaused: () => deps.ai.isPaused(),
  };
  const campaignPublisher = createCampaignPublisher({
    ...campaignChecks,
    images: adImages,
    videos: adVideos,
  });
  // Day 20 (D30): pause, resume and budget; the syncs, which pause at the monthly limit through the gateway.
  const campaignControl = createCampaignControl(campaignChecks);
  const campaignSync = createCampaignSync({
    connections: deps.metaConnections,
    gateway: createGateway({
      platform: deps.platform,
      actions: createActionRegistry(campaignChangeActions({ now: () => new Date() })),
    }),
  });
  // Week 5 (D36): what each module takes down when its business is deleted. Developer B's modules are added here
  // (docs/api/business-deletion.md).
  // Developer B's website (Week 4 day 26): domains, the host map, and what a deletion takes down.
  const websiteDomains = {
    sites: deps.sitesPublished,
    checks: createDomainChecks({ fetcher: deps.fetcher }),
    vercel: deps.vercel ?? null,
    platformDomain: sitePublishConfigFromEnv().platformDomain,
  };
  const erasers: readonly BusinessEraser[] = [
    metaBusinessEraser({ connections: deps.metaConnections }),
    websiteBusinessEraser(websiteDomains),
  ];
  // Week 7 (D43, D44): what happens with a new lead. Without a sender there is no instant reply to try.
  const { platform, leadReplySenders: senders } = deps;
  const leadConsumers = [
    ...(senders.length === 0 ? [] : [createLeadReplies({ platform, senders }).consumer]),
    leadAlertConsumer,
  ];
  // Week 8 (D45): the daily numbers of the main dashboard.
  const rollups = createMetricsRollups({ store: deps.metricsRollup });
  return [
    businessDeletionStopHandler({ erasers, vault: deps.vault }),
    businessEraseHandler({
      erasers,
      store: deps.businessErasure,
      storage: deps.storage,
      email: deps.email,
    }),
    businessDeletionEmailHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    invitationEmailHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    aiTestHandler(deps.ai),
    emailAlertHandler({ email: deps.email, webAppUrl: deps.webAppUrl }),
    testBroadcastHandler,
    approvalExpireHandler(),
    brainChangedHandler({ ai: deps.ai, brainMemory: deps.brainMemory }),
    brainWebsiteScanHandler({ fetcher: deps.fetcher }),
    brainDraftHandler({ ai: deps.ai }),
    brainWriteHandler({ ai: deps.ai }),
    brainBrochureExtractHandler({ storage: deps.storage }),
    brainBrochureCleanupHandler({ storage: deps.storage }),
    mediaProcessHandler({ storage: deps.storage }),
    mediaCleanupHandler({ storage: deps.storage }),
    siteGenerateHandler({ ai: deps.ai }),
    sitePublishHandler({
      storage: deps.storage,
      sites: deps.sitesPublished,
      ...sitePublishConfigFromEnv(),
    }),
    domainGoLiveHandler(websiteDomains),
    domainCheckHandler(websiteDomains),
    siteHostsHandler(websiteDomains),
    siteOfflineHandler(websiteDomains),
    formPrivacyCleanupHandler(),
    contactEraseHandler({ maintenance: deps.maintenance }),
    contactImportPreviewHandler({ storage: deps.storage, ai: deps.ai }),
    contactImportRunHandler({ storage: deps.storage, ai: deps.ai }),
    contactImportCleanupHandler({ storage: deps.storage }),
    contactExportRunHandler({ storage: deps.storage }),
    contactExportCleanupHandler({ storage: deps.storage }),
    contactFileCleanupHandler({ storage: deps.storage }),
    metaAssetsSyncHandler(deps.metaConnections),
    metaTokenHealthHandler(deps.metaConnections),
    metaDataDeletionHandler(deps.metaConnections, deps.metaCallbacks),
    metaLeadProcessHandler(deps.metaLeads),
    metaLeadsSafetyNetHandler(deps.metaLeads),
    metaLeadsCleanupHandler(deps.metaLeads),
    ...eventHandlers([...leadConsumers, ...rollups.consumers]),
    rollups.nightlyHandler(),
    leadFollowUpHandler(),
    metaAdImagesSendHandler(adImages),
    metaAdVideoHandler(adVideos),
    metaCampaignPublishHandler(campaignPublisher),
    metaCampaignStartHandler(campaignPublisher),
    metaCampaignDeleteHandler(campaignPublisher),
    metaCampaignPauseHandler(campaignControl),
    metaCampaignChangeHandler(campaignControl),
    ...metaCampaignSyncHandlers(campaignSync),
    scheduledTaskChangeHandler(),
  ];
}
