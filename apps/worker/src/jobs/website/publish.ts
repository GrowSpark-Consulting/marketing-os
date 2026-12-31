/**
 * Handler of `site.publish` (packages/gateway website-actions.ts; Week 4 plan day 24; D33; review P1 to P6): publishes the
 * draft, or an earlier version again (a rollback), as a new immutable version.
 *
 * In this order, so a visitor never sees half a publish and a job run twice makes one version (review P3):
 * 1. The version row is reserved (number = the last + 1), kept by `job_id`, unique per business. A run again finds it.
 * 2. The snapshot is written to sites-published. A run again that finds it written publishes those bytes.
 * 3. In one transaction: the site's free address is claimed and live (D38; 409 `domain_taken` refuses the publish), the
 *    version becomes the live one, and the activity is logged.
 * 4. Last, the host map entries of the free address and every live domain: the renderer shows the new version from then on.
 *
 * A draft that changed since the request (its version on the screen) is not published: the site says why. So does a
 * picture or form that was deleted. Infrastructure errors are retried; on the last attempt the site says it failed.
 */
import { createHash, randomUUIDv7 } from 'node:crypto';
import {
  DOMAIN_TAKEN_REASON,
  SITE_PUBLISH_ACTION,
  siteSnapshotSchema,
  type SiteSnapshot,
} from '@marketing-os/contracts';
import { AppError, getContext, recordActivity } from '@marketing-os/core';
import { claimDomain, markDomainLive, sitePublishJob } from '@marketing-os/gateway';
import { defineJob } from '@marketing-os/queue';
import { snapshotKey, type SitesPublishedStorage, type Storage } from '@marketing-os/storage';
import type { JsonInput } from '../brain/rows.js';
import { siteHostEntries, writeHostEntries } from './hosts.js';
import { buildDraftSnapshot, PublishRefusedError } from './snapshot.js';

export interface SitePublishDependencies {
  storage: Pick<Storage, 'publicUrl'>;
  sites: SitesPublishedStorage;
  /** Where the site's forms are sent (`apiOrigin` of the snapshot). */
  apiOrigin: string;
  /** The free address's domain: `{slug}.{platformDomain}`. */
  platformDomain: string;
  now?: () => Date;
}

export interface SitePublishResult {
  versionId: string | null;
  number: number | null;
}

const FAILED =
  'The website could not be published this time. Nothing changed for visitors; try again later.';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encode = (snapshot: SiteSnapshot) => new TextEncoder().encode(JSON.stringify(snapshot));
/** What `site_versions.pages` keeps of a snapshot: the ad wizard's list of published pages (day 27). */
const pageLinks = (snapshot: SiteSnapshot) =>
  snapshot.pages.map(({ path, title, kind }) => ({ path, title, kind }));

/** Sites and platform config from the environment (CLAUDE.md rule 6). */
export function sitePublishConfigFromEnv(
  env: Readonly<Record<string, string | undefined>> = process.env,
) {
  const domain = env.SITES_PLATFORM_DOMAIN?.trim().toLowerCase();
  const origin = env.SITES_API_ORIGIN?.trim();
  return {
    platformDomain: domain === undefined || domain === '' ? 'sites.localhost' : domain,
    apiOrigin:
      origin === undefined || origin === '' ? 'http://localhost:4000' : origin.replace(/\/+$/, ''),
  };
}

export function sitePublishHandler(deps: SitePublishDependencies) {
  const now = deps.now ?? (() => new Date());

  async function refuse(siteId: string, reason: string): Promise<SitePublishResult> {
    await getContext().db.site.updateMany({
      where: { id: siteId },
      data: {
        publishState: 'failed',
        publishFailure: reason.slice(0, 300),
        publishApprovalId: null,
      },
    });
    return { versionId: null, number: null };
  }

  return defineJob(
    sitePublishJob,
    async ({ payload, jobId, ctx, willRetry }): Promise<SitePublishResult> => {
      const db = ctx.db;
      const site = await db.site.findFirst({ where: { id: payload.siteId, deletedAt: null } });
      if (site === null) return { versionId: null, number: null };
      const freeHost = `${site.slug}.${deps.platformDomain}`;

      try {
        // 1. The version: reserved by this job, or found again on a re-run.
        let version = await db.siteVersion.findFirst({ where: { jobId } });
        if (version !== null && site.liveVersionId === version.id) {
          await writeHostEntries(
            deps.sites,
            await siteHostEntries(db, site.id, deps.platformDomain, version.publishedAt),
          );
          return { versionId: version.id, number: version.number };
        }

        let built: SiteSnapshot;
        let forms: unknown[] = [];
        const last = await db.siteVersion.findFirst({
          where: { siteId: site.id },
          orderBy: { number: 'desc' },
        });
        const number = version?.number ?? (last?.number ?? 0) + 1;
        const publishedAt = version?.publishedAt ?? now();
        if (payload.rollbackToVersionId !== undefined) {
          const from = await db.siteVersion.findFirst({
            where: { id: payload.rollbackToVersionId, siteId: site.id },
          });
          const bytes = from === null ? null : await deps.sites.getSnapshot(site.id, from.number);
          if (from === null || bytes === null) {
            return await refuse(site.id, 'That earlier version can no longer be found.');
          }
          const old = siteSnapshotSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
          built = { ...old, versionNumber: number, publishedAt: publishedAt.toISOString() };
          forms = old.forms;
          version ??= await db.siteVersion.create({
            data: {
              id: randomUUIDv7(),
              businessId: ctx.requireBusinessId(),
              siteId: site.id,
              number,
              kind: 'rollback',
              rolledBackFrom: from.number,
              draftVersion: null,
              contentHash: sha256(encode(built)),
              snapshotKey: snapshotKey(site.id, number),
              pageCount: built.pages.length,
              forms: forms as JsonInput,
              pages: pageLinks(built) as JsonInput,
              publishedByKind: payload.userId === undefined ? 'ai' : 'member',
              publishedByUserId: payload.userId ?? null,
              approvalId: payload.approvalId ?? null,
              jobId,
              publishedAt,
            },
          });
        } else {
          if (version === null && site.draftVersion !== payload.draftVersion) {
            return await refuse(
              site.id,
              'The website changed after you asked to publish it. Look at it again, then publish it.',
            );
          }
          const result = await buildDraftSnapshot({
            siteId: site.id,
            versionNumber: number,
            publishedAt,
            apiOrigin: deps.apiOrigin,
            storage: deps.storage,
          });
          built = result.snapshot;
          forms = result.forms;
          version ??= await db.siteVersion.create({
            data: {
              id: randomUUIDv7(),
              businessId: ctx.requireBusinessId(),
              siteId: site.id,
              number,
              kind: 'publish',
              draftVersion: payload.draftVersion ?? null,
              contentHash: sha256(encode(built)),
              snapshotKey: snapshotKey(site.id, number),
              pageCount: built.pages.length,
              forms: forms as JsonInput,
              pages: pageLinks(built) as JsonInput,
              publishedByKind: payload.userId === undefined ? 'ai' : 'member',
              publishedByUserId: payload.userId ?? null,
              approvalId: payload.approvalId ?? null,
              jobId,
              publishedAt,
            },
          });
        }

        // 2. The snapshot: what an earlier run of this job wrote stays (a version never changes).
        const written = await deps.sites.getSnapshot(site.id, number);
        let bytes: Uint8Array = encode(built);
        if (written === null) {
          await deps.sites.putSnapshot(site.id, number, bytes);
        } else {
          bytes = written;
          const stored = siteSnapshotSchema.parse(JSON.parse(new TextDecoder().decode(written)));
          forms = stored.forms;
          built = stored;
        }

        // 3. Live, with its free address.
        const reserved = version;
        await db.$transaction(async (tx) => {
          await tx.siteVersion.update({
            where: { id: reserved.id },
            data: {
              contentHash: sha256(bytes),
              pageCount: built.pages.length,
              forms: forms as JsonInput,
              pages: pageLinks(built) as JsonInput,
            },
          });
          await claimDomain(ctx, freeHost, site.id, tx);
          await markDomainLive(ctx, freeHost, tx);
          await tx.site.update({
            where: { id: site.id },
            data: {
              liveVersionId: reserved.id,
              publishState: 'idle',
              publishApprovalId: null,
              publishFailure: null,
            },
          });
          await recordActivity(
            reserved.kind === 'rollback' ? 'site.rolled_back' : 'site.published',
            { type: 'site', id: site.id },
            null,
            { versionId: reserved.id, number: reserved.number, action: SITE_PUBLISH_ACTION },
            tx,
          );
        });

        // 4. The host map, last: the free address and every live domain (day 26).
        await writeHostEntries(
          deps.sites,
          await siteHostEntries(db, site.id, deps.platformDomain, publishedAt),
        );
        return { versionId: reserved.id, number };
      } catch (error) {
        if (error instanceof PublishRefusedError) return refuse(site.id, error.message);
        const reason =
          error instanceof AppError
            ? (error.details as { reason?: unknown } | undefined)?.reason
            : undefined;
        if (reason === DOMAIN_TAKEN_REASON) {
          // The free address belongs to another business now (D38): never which one.
          return refuse(
            site.id,
            'Your free web address is taken. Change it in the site settings, then publish again.',
          );
        }
        if (!willRetry(error)) await refuse(site.id, FAILED);
        throw error;
      }
    },
    ({ payload, ctx }) =>
      ctx.db.site.updateMany({
        where: { id: payload.siteId, publishState: { in: ['queued', 'waiting_approval'] } },
        data: { publishState: 'failed', publishFailure: FAILED },
      }),
  );
}
