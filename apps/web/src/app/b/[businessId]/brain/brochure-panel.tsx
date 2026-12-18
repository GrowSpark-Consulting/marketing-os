'use client';

import {
  BROCHURE_FILE_TYPES,
  type Brain,
  type Brochure,
  type FoundItems,
} from '@marketing-os/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toConfirmBody, toFoundItemGroups } from '@/components/brain/brain-adapter';
import { BrochureUpload, type UploadProgress } from '@/components/brain/brochure-upload';
import { FoundItemsCard } from '@/components/brain/found-items-card';
import { AiWorkingState } from '@/components/ai/ai-working-state';
import { Card, CardHeader } from '@/components/ui/card';
import { describeError, UserFacingError } from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';
import { isAbortError, putSignedUpload } from '@/lib/api/upload';
import { declaredContentType, largestAllowed, uploadFormats } from '@/lib/file-types';

const FORMATS = uploadFormats(BROCHURE_FILE_TYPES);
const MAX_BYTES = largestAllowed(BROCHURE_FILE_TYPES);
/** How often the brochure is read while it is being read (no progress figure: D18 style). */
const POLL_MS = 2_000;
const GIVE_UP_MS = 2 * 60_000;

const FAILURE_TEXT: Record<NonNullable<Brochure['failureReason']>, string> = {
  upload_expired: 'The upload was not finished in time. Upload the file again.',
  upload_missing: 'The file did not arrive. Upload it again.',
  wrong_type:
    'This file is not really a PDF, Word document or text file. Choose another file and try again.',
  no_text:
    'This PDF is a scan, so there is no text to read. Upload a PDF with text, or a Word document.',
  password_protected:
    'This file is protected with a password. Remove the password and upload it again.',
  extraction_failed: 'We could not read this file. Upload it again, or try another file.',
};

type PanelState =
  | { status: 'idle' }
  | { status: 'reading'; brochure: Brochure }
  | { status: 'ready'; brochure: Brochure; found: FoundItems }
  | { status: 'failed'; message: string };

export type BrochurePanelProps = {
  businessId: string;
  canEdit: boolean;
  locale: string;
  /** After confirm: the saved Brain, and whether new services, offers or audiences were added. */
  onSaved: (brain: Brain, addedItems: boolean) => void;
};

/**
 * Brochure upload on the Brain page (shared/brain-sources.ts): ask for a signed link, PUT the file
 * straight to storage, complete, then read the brochure until it is ready and show the confirm
 * card. Nothing is saved to the Brain before Save on the card.
 */
export function BrochurePanel({ businessId, canEdit, locale, onSaved }: BrochurePanelProps) {
  const api = useApi();
  const [state, setState] = useState<PanelState>({ status: 'idle' });
  const readingSince = useRef(0);

  const upload = useCallback(
    async (file: File, { onProgress, signal }: UploadProgress) => {
      const contentType = declaredContentType(file, BROCHURE_FILE_TYPES);
      if (contentType === null) throw new UserFacingError('This file type is not accepted.');
      setState({ status: 'idle' });
      const { brochure, upload: link } = await api.createBrochure(
        businessId,
        { fileName: file.name, contentType, sizeBytes: file.size },
        newIdempotencyKey(),
      );
      try {
        await putSignedUpload(link, file, { onProgress, signal });
      } catch (error) {
        // Cancelled or failed: remove the half-made brochure (its link is single-use anyway).
        void api.deleteBrochure(businessId, brochure.id).catch(() => undefined);
        throw error;
      }
      const completed = await api.completeBrochure(businessId, brochure.id, newIdempotencyKey());
      readingSince.current = Date.now();
      setState(
        completed.status === 'failed'
          ? {
              status: 'failed',
              message: FAILURE_TEXT[completed.failureReason ?? 'extraction_failed'],
            }
          : { status: 'reading', brochure: completed },
      );
    },
    [api, businessId],
  );

  // While the brochure is being read: read it again every 2 seconds until ready or failed.
  const readingId = state.status === 'reading' ? state.brochure.id : null;
  useEffect(() => {
    if (readingId === null) return;
    const controller = new AbortController();
    const timer = setInterval(() => {
      void (async () => {
        try {
          const brochure = await api.getBrochure(businessId, readingId, controller.signal);
          if (brochure.status === 'ready') {
            clearInterval(timer);
            const found = await api.getBrochureFoundItems(businessId, readingId, controller.signal);
            setState({ status: 'ready', brochure, found });
          } else if (brochure.status === 'failed') {
            clearInterval(timer);
            setState({
              status: 'failed',
              message: FAILURE_TEXT[brochure.failureReason ?? 'extraction_failed'],
            });
          } else if (Date.now() - readingSince.current > GIVE_UP_MS) {
            clearInterval(timer);
            setState({
              status: 'failed',
              message: 'Reading this file is taking longer than usual. Come back to it later.',
            });
          }
        } catch (error) {
          if (isAbortError(error)) return;
          clearInterval(timer);
          setState({ status: 'failed', message: describeError(error) });
        }
      })();
    }, POLL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
    };
  }, [api, businessId, readingId]);

  return (
    <section aria-label="Brochure" className="flex flex-col gap-4">
      <Card>
        <CardHeader
          title="Add from a brochure"
          description="Upload a brochure or price list. We read it and show what we found; nothing is saved until you choose."
        />
        {canEdit ? (
          <BrochureUpload
            formats={FORMATS}
            maxBytes={MAX_BYTES}
            locale={locale}
            onUpload={upload}
            disabled={state.status === 'reading'}
          />
        ) : (
          <p className="text-body text-fg-subtle">
            Owners, Admins and Editors can upload a brochure.
          </p>
        )}
      </Card>
      {state.status === 'reading' && (
        <AiWorkingState phase="working" taskLabel={`Reading ${state.brochure.fileName}…`} />
      )}
      {state.status === 'failed' && (
        <p role="alert" className="text-body text-danger-fg">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        <FoundItemsCard
          key={state.brochure.id}
          title={`Found in ${state.brochure.fileName}`}
          groups={toFoundItemGroups(state.found)}
          canEdit={canEdit && state.found.confirmedAt === null}
          onConfirm={async (confirmed) => {
            const { items, problem } = toConfirmBody(state.found, confirmed);
            if (problem !== null) throw new UserFacingError(problem);
            const result = await api.confirmBrochureItems(
              businessId,
              state.brochure.id,
              { items },
              newIdempotencyKey(),
            );
            onSaved(result.brain, result.savedItems > 0);
          }}
        />
      )}
    </section>
  );
}
