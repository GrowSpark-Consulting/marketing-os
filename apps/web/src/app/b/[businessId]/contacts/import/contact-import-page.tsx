'use client';

import {
  CONTACT_IMPORT_FILE_TYPES,
  hasPermission,
  type ContactImport,
  type SignedDownload,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import type { UploadProgress } from '@/components/brain/brochure-upload';
import { useBusiness } from '@/components/business/business-context';
import {
  IMPORT_CONSENT_BASES,
  IMPORT_CONSENT_CHANNELS,
  importFailureMessage,
  isImportBusy,
  toImportFields,
  toImportRun,
  toPreviewState,
  toStartImportBody,
} from '@/components/contacts/import-adapter';
import { ImportWizard } from '@/components/contacts/import-wizard';
import { ApiRequestError, describeError, UserFacingError } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';
import { isAbortError, putSignedUpload } from '@/lib/api/upload';
import { declaredContentType, largestAllowed, uploadFormats } from '@/lib/file-types';

const FORMATS = uploadFormats(CONTACT_IMPORT_FILE_TYPES);
const MAX_BYTES = largestAllowed(CONTACT_IMPORT_FILE_TYPES);
/** The contract's polling rule while the file is read or imported. */
export const IMPORT_POLL_MS = 2_000;

/** Errors worth another poll: the API or the network was briefly unavailable. */
function isTransient(error: unknown): boolean {
  return (
    error instanceof ApiRequestError &&
    ['SERVICE_UNAVAILABLE', 'NETWORK_ERROR', 'RATE_LIMITED'].includes(error.code)
  );
}

/** Starts the browser download of a short-lived signed link. */
export function openDownload(link: SignedDownload): void {
  const anchor = document.createElement('a');
  anchor.href = link.url;
  anchor.download = link.fileName;
  anchor.rel = 'noopener noreferrer';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export type ContactImportPageProps = {
  /** An import being followed (from `?import=`), so a reload picks it up again. */
  importId?: string | undefined;
};

/**
 * Import contacts (shared/contact-imports.ts; D19, D20): upload straight to storage with a signed
 * link, the server reads a preview, the member confirms columns and consent, the server imports.
 * Owner, Admin and Editor (`drafts.write`); the API checks again.
 */
export function ContactImportPage({ importId }: ContactImportPageProps) {
  const { business } = useBusiness();
  const api = useApi();
  const router = useRouter();
  const canImport = hasPermission(business.role, 'drafts.write');
  const base = `/b/${business.id}/contacts`;

  const [record, setRecord] = useState<ContactImport | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // A followed import (reload, or a link): read it once.
  useEffect(() => {
    if (importId === undefined) return;
    const controller = new AbortController();
    api.getContactImport(business.id, importId, controller.signal).then(
      (loaded) => {
        setRecord(loaded);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoadError(describeError(error));
      },
    );
    return () => {
      controller.abort();
    };
  }, [api, business.id, importId]);

  // While the server reads or imports: read the import again every 2 seconds.
  const busyId = record !== null && isImportBusy(record) ? record.id : null;
  useEffect(() => {
    if (busyId === null) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      api.getContactImport(business.id, busyId, controller.signal).then(
        (next) => {
          if (!isImportBusy(next)) clearInterval(timer);
          setRecord(next);
        },
        (error: unknown) => {
          if (isAbortError(error) || controller.signal.aborted || isTransient(error)) return;
          clearInterval(timer);
          setLoadError(describeError(error));
        },
      );
    }, IMPORT_POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, business.id, busyId]);

  const upload = useCallback(
    async (file: File, { onProgress, signal }: UploadProgress) => {
      const contentType = declaredContentType(file, CONTACT_IMPORT_FILE_TYPES);
      if (contentType === null) throw new UserFacingError('Choose a CSV or Excel (.xlsx) file.');
      setLoadError(null);
      setRecord(null);
      const created = await api.createContactImport(
        business.id,
        { fileName: file.name, contentType, sizeBytes: file.size },
        newIdempotencyKey(),
      );
      try {
        await putSignedUpload(created.upload, file, { onProgress, signal });
      } catch (error) {
        // Cancelled or failed: close the half-made import (its link is single-use anyway).
        void api
          .cancelContactImport(business.id, created.import.id, newIdempotencyKey())
          .catch(() => undefined);
        throw error;
      }
      const completed = await api.completeContactImport(
        business.id,
        created.import.id,
        newIdempotencyKey(),
      );
      setRecord(completed);
      router.replace(`${base}/import?import=${completed.id}` as Route);
    },
    [api, base, business.id, router],
  );

  const startOver = () => {
    if (record !== null && ['uploading', 'reading', 'preview_ready'].includes(record.status)) {
      void api
        .cancelContactImport(business.id, record.id, newIdempotencyKey())
        .catch(() => undefined);
    }
    setRecord(null);
    setLoadError(null);
    router.replace(`${base}/import` as Route);
  };

  const run = toImportRun(record);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-caption text-fg-muted">
        <Link href={base as Route} className="font-semibold text-brand underline">
          Back to Contacts & Leads
        </Link>
      </p>
      {loadError && (
        <p role="alert" className="text-body text-danger-fg">
          {loadError}
        </p>
      )}
      <ImportWizard
        formats={FORMATS}
        maxBytes={MAX_BYTES}
        locale={business.locale}
        onUpload={upload}
        preview={toPreviewState(record)}
        fields={record === null ? [] : toImportFields(record)}
        consentChannels={IMPORT_CONSENT_CHANNELS}
        consentBases={IMPORT_CONSENT_BASES}
        run={run}
        onStart={async (mapping, consent, notes) => {
          if (record === null) return;
          const started = await api.startContactImport(
            business.id,
            record.id,
            toStartImportBody(record, mapping, consent, notes),
            newIdempotencyKey(),
          );
          setRecord(started);
          if (started.status === 'failed') throw new UserFacingError(importFailureMessage(started));
        }}
        onDownloadErrors={
          record?.hasErrorReport
            ? async () => {
                openDownload(await api.getImportErrorReportLink(business.id, record.id));
              }
            : undefined
        }
        onStartOver={startOver}
        onCancelImport={async () => {
          if (record === null) return;
          setRecord(
            await api.cancelContactImport(business.id, record.id, newIdempotencyKey()),
          );
        }}
        canImport={canImport}
      />
      {run.status === 'completed' && (
        <p className="text-body">
          <Link href={base as Route} className="font-semibold text-brand underline">
            See your contacts
          </Link>
        </p>
      )}
    </div>
  );
}
