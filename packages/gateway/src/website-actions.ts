/**
 * `site.publish` and `domain.go_live` (V1 plan 9.7; Week 4 plan D21; D33): who may, and what has to wait in the
 * Approvals inbox. What a publish does belongs to the website module: it gives the facts to decide on
 * (`WebsiteModule`), and attaches its handlers to the two jobs with `defineJob(sitePublishJob, …)`.
 *
 * An Owner or Admin approves their own request at the click, after confirming exactly what goes live (409
 * `confirmation_required` with the summary until then). An Editor's request waits in the inbox; the AI's always does,
 * also on Autopilot. Everything is checked again on approve: a draft that changed closes the approval (409
 * `draft_changed`), as for campaigns.
 *
 * Until the website module is connected both actions answer 503, so nothing is queued that nobody handles.
 */
import {
  DOMAIN_GO_LIVE_ACTION,
  domainGoLiveInputSchema,
  GO_LIVE_SUMMARY_PAGES,
  SITE_PUBLISH_ACTION,
  sitePublishInputSchema,
  type DomainGoLiveInput,
  type GoLiveSummary,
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
import { claimDomain } from './domains/claims.js';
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

/** A page as visitors see it. */
export interface SitePage {
  /** `/` or `/offers/check-up`. */
  path: string;
  title: string;
}

export interface LiveDomain {
  domain: string;
  /** In words, for the person who decides: "We host the whole website". */
  modeLabel: string;
  /** Folder mode: the client's own server, shown to the person who decides. */
  originAddress: string | null;
}

export interface SitePublishFacts {
  siteName: string;
  /** Every page of what goes live: of the draft, or of the version to publish again. */
  pages: SitePage[];
  /** The site's domains that are live now. */
  domains: LiveDomain[];
  /** A version of this site was live before. False: this is the first publish. */
  publishedBefore: boolean;
  /** The draft's version now; it goes up with every change. */
  draftVersion: number;
  /** For a rollback: the number of the version to publish again; null when this site has no such version. */
  rollbackToNumber?: number | null;
}

export interface DomainGoLiveFacts extends LiveDomain {
  /** The site that visitors of the domain see. */
  siteId: string;
  siteName: string;
  /** The number of the site's published version; null: nothing is published yet. */
  publishedVersion: number | null;
  /** Every page of that version. */
  pages: SitePage[];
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
const siteNotPublished = () =>
  conflict('site_not_published', 'Publish the website first, then put its domain live.');

const byAi = () => getContext().actorType === 'ai';

/** The order of the module's lists does not matter: the same facts always give the same summary. */
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
/** A change on a page that is not listed also changes the draft's or the published version's number. */
function pagesShown(pages: readonly SitePage[]) {
  const sorted = pages
    .map(({ path, title }) => ({ path, title }))
    .sort((a, b) => compare(a.path, b.path));
  return { pages: sorted.slice(0, GO_LIVE_SUMMARY_PAGES), pageCount: sorted.length };
}
const domainsShown = (domains: readonly LiveDomain[]) =>
  domains
    .map(({ domain, modeLabel, originAddress }) => ({ domain, modeLabel, originAddress }))
    .sort((a, b) => compare(a.domain, b.domain));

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
      alwaysAsk: byAi,
      confirmation: async (input): Promise<Omit<GoLiveSummary, 'version'>> => {
        const facts = await siteFacts(input);
        const back = facts.rollbackToNumber ?? null;
        return {
          action: SITE_PUBLISH_ACTION,
          siteName: facts.siteName,
          ...pagesShown(facts.pages),
          snapshot:
            input.rollbackToVersionId !== undefined && back !== null
              ? { kind: 'published_version', version: back }
              : { kind: 'draft', version: facts.draftVersion },
          firstPublish: !facts.publishedBefore,
          domains: domainsShown(facts.domains),
        };
      },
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
        const { siteName, publishedBefore, rollbackToNumber, pages, domains } =
          await siteFacts(input);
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
            { label: 'Pages', value: String(pages.length) },
            ...domainsShown(domains).map(({ domain }) => ({ label: 'Live on', value: domain })),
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
      alwaysAsk: byAi,
      confirmation: async (input): Promise<Omit<GoLiveSummary, 'version'>> => {
        const facts = await domainFacts(input);
        // `check` refused a site without a published version before this.
        if (facts.publishedVersion === null) throw siteNotPublished();
        return {
          action: DOMAIN_GO_LIVE_ACTION,
          siteName: facts.siteName,
          ...pagesShown(facts.pages),
          snapshot: { kind: 'published_version', version: facts.publishedVersion },
          firstPublish: false,
          domains: domainsShown([facts]),
        };
      },
      limits: () => ({ changesLive: true }),
      check: async (input) => {
        const facts = await domainFacts(input);
        if (facts.publishedVersion === null) throw siteNotPublished();
        if (facts.notReadyReason !== null) throw conflict('domain_not_ready', facts.notReadyReason);
      },
      describe: async (input) => {
        const { domain, siteName, modeLabel, originAddress, pages, publishedVersion } =
          await domainFacts(input);
        return {
          title: `Put ${domain.slice(0, 150)} live`,
          summary: `Visitors of ${domain} see the website “${siteName}” from then on.`,
          details: [
            { label: 'Domain', value: domain },
            { label: 'Website', value: siteName },
            { label: 'Published version', value: `Version ${String(publishedVersion)}` },
            { label: 'Pages', value: String(pages.length) },
            { label: 'How', value: modeLabel },
            ...(originAddress === null
              ? []
              : [{ label: 'Other pages come from', value: originAddress }]),
          ],
        };
      },
      onApprovalRequested: async (tx, input, approval) =>
        module().onApprovalRequested?.(tx, { type: DOMAIN_GO_LIVE_ACTION, input }, approval),
      inTransaction: async (tx, input, jobId, allowed) => {
        const { domain, siteId } = await domainFacts(input);
        // 409 `domain_taken` undoes the approval or the click. The module's job marks it live (D38).
        await claimDomain(getContext(), domain, siteId, tx);
        await module().onQueued?.(tx, { type: DOMAIN_GO_LIVE_ACTION, input }, jobId, allowed);
      },
    }),
  ];
}
