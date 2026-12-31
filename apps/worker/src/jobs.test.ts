import type { Ai } from '@marketing-os/ai';
import type { BrainMemoryStore, MetricsRollupStore } from '@marketing-os/db';
import type { BusinessErasureStore, MaintenanceStore } from '@marketing-os/db/maintenance';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import type { MetaCallbackStore } from '@marketing-os/db/meta-callbacks';
import type { MetaConnections, MetaLeads, PolicySource } from '@marketing-os/gateway';
import type {
  BusinessFilesStorage,
  RangeStorage,
  SitesPublishedStorage,
  Storage,
} from '@marketing-os/storage';
import type { Vault } from '@marketing-os/vault';
import { createLogEmailSender, createLogger } from '@marketing-os/core';
import { definitionsByName } from '@marketing-os/queue';
import { describe, expect, it } from 'vitest';
import { jobDefinitions } from './jobs.js';

describe('worker job definitions', () => {
  const definitions = jobDefinitions({
    email: createLogEmailSender({ logger: createLogger({ level: 'silent' }), appEnv: 'local' }),
    webAppUrl: 'http://localhost:3000',
    ai: {} as Ai,
    brainMemory: {} as BrainMemoryStore,
    fetcher: {} as SafeFetcher,
    storage: {} as Storage & RangeStorage & BusinessFilesStorage,
    sitesPublished: {} as SitesPublishedStorage,
    maintenance: {} as MaintenanceStore,
    businessErasure: {} as BusinessErasureStore,
    vault: {} as Vault,
    metaConnections: {} as MetaConnections,
    metaCallbacks: {} as MetaCallbackStore,
    metaLeads: {} as MetaLeads,
    leadReplySenders: [],
    metaPublishEnabled: false,
    platform: {} as PolicySource,
    metricsRollup: {} as MetricsRollupStore,
  });

  it('registers every job once, on a known queue', () => {
    const byName = definitionsByName(definitions);
    expect([...byName.keys()]).toEqual([
      // Week 5 (D36): deleting a business.
      'business.deletion_stop',
      'business.erase',
      'business.deletion_email',
      'email.invitation',
      'ai.test',
      'email.alert',
      'test.broadcast',
      'approvals.expire',
      'brain.changed',
      'brain.website_scan',
      'brain.draft',
      'brain.write',
      'brain.brochure_extract',
      'brain.brochure_cleanup',
      'media.process',
      'media.cleanup',
      // Week 4 plan day 24: the website module's AI generation.
      'site.generate',
      'site.publish',
      'domain.go_live',
      'domain.check',
      'site.hosts',
      'site.offline',
      'form.privacy_cleanup',
      'contacts.erase',
      'contacts.import_preview',
      'contacts.import_run',
      'contacts.import_cleanup',
      'contacts.export_run',
      'contacts.export_cleanup',
      'contacts.file_cleanup',
      'meta.assets_sync',
      'meta.token_health',
      'meta.data_deletion',
      // Day 16: leads from Meta instant forms, and the lead.received event. Week 7: its delivery to each consumer.
      'meta.lead_process',
      'meta.leads_safety_net',
      'meta.leads_cleanup',
      'lead.received',
      'event.deliver',
      // Week 8: a module's numbers of one day, and the nightly refresh of the dashboard's daily numbers.
      'module.metrics_reported',
      'metrics.nightly_refresh',
      // Week 7: the reminder to call a lead that is still New.
      'lead.follow_up_reminder',
      // Day 18: a draft's images to the ad account's image library.
      'meta.ad_images_send',
      // Day 22: one video of a campaign draft → the ad account.
      'meta.ad_video',
      // Day 19: publish a campaign, its scheduled start, and delete what an unfinished publish made.
      'meta.campaign_publish',
      'meta.campaign_start',
      'meta.campaign_delete',
      // Day 20: pause, resume and budget; the hidden status and insights syncs.
      'meta.campaign_pause',
      'meta.campaign_change',
      'meta.campaign_status_sync',
      'meta.insights_sync',
      'meta.insights_resync',
      // Day 23: tells people when a Page stopped bringing leads.
      'meta.no_leads_check',
      // Day 15: applies an approved change to a scheduled task (reschedule, run now, retry).
      'scheduled_task.change',
    ]);
    for (const definition of definitions) {
      expect(['default', 'ai']).toContain(definition.type.queue);
    }
  });
});
