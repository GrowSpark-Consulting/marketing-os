'use client';

import type { CampaignDraft } from '@marketing-os/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  createCampaignsEndpoints,
  type CampaignStepBodies,
  type EditableStep,
} from '@/lib/api/endpoints-campaigns';
import {
  describeError,
  describeIssueCode,
  moduleConflictReason,
  validationIssues,
} from '@/lib/api/errors';
import { useApiData, useEndpoints } from '@/lib/api/hooks';
import { NO_EDITS, toStepBody, withoutSent, type AllEdits, type Problems } from './campaign-model';

type Failure = { message: string; problems: Problems };

/**
 * One campaign draft on screen: the server's version, the changes on top of it, and saving them.
 * Everything shown comes from the last answer, because saving one step can change another's issues.
 */
export function useCampaignDraft(businessId: string, draftId: string) {
  const api = useEndpoints(createCampaignsEndpoints);
  const loaded = useApiData(`campaign-draft:${businessId}:${draftId}`, (signal) =>
    api.getDraft(businessId, draftId, signal),
  );
  /** The newest answer after the first load. */
  const [latest, setLatest] = useState<CampaignDraft | null>(null);
  const [edits, setEdits] = useState<AllEdits>(NO_EDITS);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  /** Counts saves, so a read that started before one never puts the older draft back. */
  const saves = useRef(0);

  const draft = latest ?? (loaded.state.status === 'success' ? loaded.state.data : null);

  const edit = useCallback(<S extends EditableStep>(step: S, part: AllEdits[S]) => {
    setFailure(null);
    setEdits((current) => ({ ...current, [step]: { ...current[step], ...part } }));
  }, []);
  const discard = useCallback((step: EditableStep) => {
    setFailure(null);
    setEdits((current) => ({ ...current, [step]: {} }));
  }, []);

  /** Reads the draft again and answers with it, for what changed outside this screen. */
  const reread = useCallback(async (): Promise<CampaignDraft> => {
    const before = saves.current;
    const read = await api.getDraft(businessId, draftId);
    if (saves.current === before) setLatest(read);
    return read;
  }, [api, businessId, draftId]);
  const refresh = useCallback(async () => {
    await reread();
  }, [reread]);

  /** Runs one request at a time that answers with the draft; null when it failed (see `failure`). */
  const run = async (request: () => Promise<CampaignDraft>): Promise<CampaignDraft | null> => {
    if (inFlight.current) return null;
    inFlight.current = true;
    setSaving(true);
    setFailure(null);
    try {
      const answer = await request();
      saves.current += 1;
      setLatest(answer);
      return answer;
    } catch (error) {
      const issues = validationIssues(error);
      setFailure({
        message:
          issues.length > 0
            ? 'Nothing was saved. Check the fields marked in red.'
            : describeError(error),
        problems: Object.fromEntries(issues.map((i) => [i.path, describeIssueCode(i)])),
      });
      const reason = moduleConflictReason(error);
      if (reason === 'draft_changed' || reason === 'draft_submitted') {
        // Show what it is now; the changes on screen stay. Failing only keeps the older version.
        await refresh().catch(() => undefined);
      }
      return null;
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const send = async <S extends EditableStep>(
    step: S,
    body: CampaignStepBodies[S],
    sent: AllEdits[S],
  ): Promise<CampaignDraft | null> => {
    const saved = await run(() => api.saveStep(businessId, draftId, step, body));
    if (saved !== null) {
      setEdits((current) => ({ ...current, [step]: withoutSent(current[step], sent) }));
    }
    return saved;
  };

  /**
   * Saves a ready-made body exactly as it is (an accepted AI audience, images to send again). It takes
   * the place of what was typed in the same fields; other changes stay unsaved.
   */
  const saveBody = <S extends EditableStep>(step: S, body: CampaignStepBodies[S]) => {
    const replaced = Object.entries(edits[step]).filter(([field]) => field in body);
    return send(step, body, Object.fromEntries(replaced) as AllEdits[S]);
  };

  /** "Check again": the server looks at the landing page and everything else once more. */
  const recheck = () => run(() => api.recheck(businessId, draftId));

  /** Saves the changes of a step. An untouched step is saved once too, which marks it as started. */
  const save = async (step: EditableStep): Promise<CampaignDraft | null> => {
    if (draft === null) return null;
    const { body, problems } = toStepBody(step, edits, draft);
    if (Object.keys(problems).length > 0) {
      setFailure({ message: 'Nothing was saved. Check the fields marked in red.', problems });
      return null;
    }
    return send(step, body, edits[step]);
  };

  return {
    state: loaded.state,
    reload: loaded.reload,
    draft,
    edits,
    edit,
    discard,
    clearFailure: useCallback(() => {
      setFailure(null);
    }, []),
    save,
    saveBody,
    recheck,
    refresh,
    reread,
    saving,
    failure,
  };
}

/** Asks before leaving the page, by a link or by closing it, while there are unsaved changes. */
export function useUnsavedWarning(unsaved: boolean): void {
  useEffect(() => {
    if (!unsaved) return;
    const onClose = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (link === null || link.getAttribute('target') === '_blank') return;
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (!window.confirm('Leave this page? Your last changes are not saved.')) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    window.addEventListener('beforeunload', onClose);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onClose);
      document.removeEventListener('click', onClick, true);
    };
  }, [unsaved]);
}
