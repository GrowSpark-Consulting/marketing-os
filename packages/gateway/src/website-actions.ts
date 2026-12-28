/**
 * `site.publish` and `domain.go_live` (V1 plan 9.7; Week 4 plan D21; D33): who may, and what has to wait in the
 * Approvals inbox. What a publish does belongs to the website module: it gives the facts to decide on
 * (`WebsiteModule`), and attaches its handlers to the two jobs with `defineJob(sitePublishJob, …)`.
 *
 * Waiting, whoever asks and whatever the autonomy level: the first publish of a site, every publish by the AI, and
 * every domain. An Owner or Admin decides in the inbox, also on their own request. Everything is checked again on
 * approve: a draft that changed closes the approval (409 `draft_changed`), as for campaigns.
 *
 * Until the website module is connected both actions answer 503, so nothing is queued that nobody handles.
 */
import {
  DOMAIN_GO_LIVE_ACTION,
  domainGoLiveInputSchema,
  SITE_PUBLISH_ACTION,
  sitePublishInputSchema,
  type DomainGoLiveInput,
  type SitePublishInput,
  type WebsiteConflictReason,
} from '@marketing-os/contracts';
import {
  ConflictError,
  getContext,
  NotFoundError,
  ServiceUnavailableError,
} from '@marketing-os/core';
import type { TenantTransaction } from '@marketing-os/db';
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';
import { defineAction, type ActionDefinition, type Allowed } from './actions.js';
import { draftChangedConflict } from './meta/campaign-store.js';

/** Builds and stores the snapshot. Exactly one of `draftVersion` and `rollbackToVersionId`. */
export const sitePublishJob = jobType({
  name: 'site.publish',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    siteId: z.uuid(),
    draftVersion: z.int().positive().optional(),
    rollbackToVersionId: z.uuid().optional(),
    approvalId: z.uuid().optional(),
  }),
});
export const domainGoLiveJob = jobType({
  name: 'domain.go_live',
  queue: 'default',
  actor: 'system',
  schema: jobPayloadBaseSchema.extend({
    domainId: z.uuid(),
    approvalId: z.uuid().optional(),
  }),
});

export interface SitePublishFacts {
  siteName: string;
  /** A version of this site was live before. False: this is the first publish. */
  publishedBefore: boolean;
  /** The draft's version now; it goes up with every change. */
  draftVersion: number;
  /** For a rollback: the number of the version to publish again; null when this site has no such version. */
  rollbackToNumber?: number | null;
}

export interface DomainGoLiveFacts {
  domain: string;
  siteName: string;
  /** In words, for the person who approves: "We host the whole website". */
  modeLabel: string;
  /** Folder mode: the client's own server, shown to the approver. */
  originAddress: string | null;
  /** The site has a published version. */
  sitePublished: boolean;
  /** Null: ownership and DNS are verified. Else what is missing, in a sentence for the person who asked. */
  notReadyReason: string | null;
}

export type WebsiteAction =
  | { type: typeof SITE_PUBLISH_ACTION; input: SitePublishInput }
  | { type: typeof DOMAIN_GO_LIVE_ACTION; input: DomainGoLiveInput };

/** What the website module supplies. Called in the current business's context; null: no such record (404). */
export interface WebsiteModule {
  sitePublishFacts(input: SitePublishInput): Promise<SitePublishFacts | null>;
  domainGoLiveFacts(input: DomainGoLiveInput): Promise<DomainGoLiveFacts | null>;
  /** In the transaction that creates the approval, e.g. to keep its ID on the site. */
  onApprovalRequested?(
    tx: TenantTransaction,
    action: WebsiteAction,
    approval: { approvalId: string; reason: string | null },
  ): Promise<void>;
  /** In the transaction that queues the job, directly or on approve. Throwing undoes it. */
  onQueued?(
    tx: TenantTransaction,
    action: WebsiteAction,
    jobId: string,
    allowed: Allowed,
  ): Promise<void>;
}

const conflict = (reason: WebsiteConflictReason, message: string) =>
  new ConflictError(message, { details: { reason } });

export function websiteActions(website: WebsiteModule | undefined): ActionDefinition[] {
  const module = (): WebsiteModule => {
    if (website === undefined) {
      throw new ServiceUnavailableError('Publishing websites is not available yet.');
    }
    return website;
  };
  async function siteFacts(input: SitePublishInput): Promise<SitePublishFacts> {
    const facts = await module().sitePublishFacts(input);
    if (facts === null) throw new NotFoundError();
    if (input.rollbackToVersionId !== undefined && (facts.rollbackToNumber ?? null) === null) {
      throw new NotFoundError();
    }
    return facts;
  }
  async function domainFacts(input: DomainGoLiveInput): Promise<DomainGoLiveFacts> {
    const facts = await module().domainGoLiveFacts(input);
    if (facts === null) throw new NotFoundError();
    return facts;
  }

  return [
    defineAction({
      type: SITE_PUBLISH_ACTION,
      permission: 'drafts.write',
      needsApproval: true,
      input: sitePublishInputSchema,
      job: sitePublishJob,
      toJobPayload: (input, base) => ({ ...base, ...input }),
      alwaysAsk: async (input) =>
        getContext().actorType === 'ai' || !(await siteFacts(input)).publishedBefore,
      limits: () => ({ changesLive: true }),
      check: async (input) => {
        const facts = await siteFacts(input);
        if (input.draftVersion !== undefined && input.draftVersion !== facts.draftVersion) {
          throw draftChangedConflict(
            'This website changed since you opened it. Look at it again, then publish it.',
          );
        }
      },
      describe: async (input) => {
        const { siteName, publishedBefore, rollbackToNumber } = await siteFacts(input);
        const back = input.rollbackToVersionId !== undefined;
        return {
          title: `${back ? 'Go back to an earlier version of' : 'Publish'} the website “${siteName.slice(0, 120)}”`,
          summary: publishedBefore
            ? 'Visitors see the new version as soon as it is published.'
            : 'The first publish: the website can be seen by everyone from then on.',
          details: [
            { label: 'Website', value: siteName },
            back
              ? { label: 'Goes back to', value: `Version ${String(rollbackToNumber)}` }
              : { label: 'Draft', value: `Version ${String(input.draftVersion)}` },
            { label: 'First publish', value: publishedBefore ? 'No' : 'Yes' },
          ],
        };
      },
      onApprovalRequested: async (tx, input, approval) =>
        module().onApprovalRequested?.(tx, { type: SITE_PUBLISH_ACTION, input }, approval),
      inTransaction: async (tx, input, jobId, allowed) =>
        module().onQueued?.(tx, { type: SITE_PUBLISH_ACTION, input }, jobId, allowed),
    }),
    defineAction({
      type: DOMAIN_GO_LIVE_ACTION,
      permission: 'drafts.write',
      needsApproval: true,
      input: domainGoLiveInputSchema,
      job: domainGoLiveJob,
      toJobPayload: (input, base) => ({ ...base, ...input }),
      alwaysAsk: () => true,
      limits: () => ({ changesLive: true }),
      check: async (input) => {
        const facts = await domainFacts(input);
        if (!facts.sitePublished) {
          throw conflict(
            'site_not_published',
            'Publish the website first, then put its domain live.',
          );
        }
        if (facts.notReadyReason !== null) throw conflict('domain_not_ready', facts.notReadyReason);
      },
      describe: async (input) => {
        const { domain, siteName, modeLabel, originAddress } = await domainFacts(input);
        return {
          title: `Put ${domain.slice(0, 150)} live`,
          summary: `Visitors of ${domain} see the website “${siteName}” from then on.`,
          details: [
            { label: 'Domain', value: domain },
            { label: 'Website', value: siteName },
            { label: 'How', value: modeLabel },
            ...(originAddress === null
              ? []
              : [{ label: 'Other pages come from', value: originAddress }]),
          ],
        };
      },
      onApprovalRequested: async (tx, input, approval) =>
        module().onApprovalRequested?.(tx, { type: DOMAIN_GO_LIVE_ACTION, input }, approval),
      inTransaction: async (tx, input, jobId, allowed) =>
        module().onQueued?.(tx, { type: DOMAIN_GO_LIVE_ACTION, input }, jobId, allowed),
    }),
  ];
}
