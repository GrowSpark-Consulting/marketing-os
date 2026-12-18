'use client';

import {
  aiWriteInProgressDetailsSchema,
  BRAIN_WRITE_TASK,
  brainFieldDefinition,
  hasPermission,
  type ApiList,
  type Brain,
  type BrainDraftDecisionResult,
  type BrainItem as ContractBrainItem,
  type UpdateBrainRequest,
} from '@marketing-os/contracts';
import { useCallback, useEffect, useState } from 'react';
import { useAiTask } from '@/components/ai/use-ai-task';
import {
  fieldDraftId,
  isBrainFieldKey,
  toBrainEditorModel,
  toFieldPatchValue,
  toItemBody,
  type BrainItems,
} from '@/components/brain/brain-adapter';
import { BrainEditor } from '@/components/brain/brain-editor';
import type { DraftDecision, WriteWithAiResult } from '@/components/brain/brain-field-row';
import type { BrainItemKind, BrainItemValue, DraftTarget } from '@/components/brain/brain-model';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { PageHeader } from '@/components/ui/page-header';
import { useToast } from '@/components/ui/toast';
import {
  ApiRequestError,
  describeError,
  moduleConflictReason,
  UserFacingError,
} from '@/lib/api/errors';
import { newIdempotencyKey, useApi } from '@/lib/api/hooks';
import { waitForJob } from '@/lib/api/jobs';
import { BrochurePanel } from './brochure-panel';

type PageState =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; brain: Brain; items: BrainItems };

/** Every page of a cursor list (the Brain's item lists are small: 100 services at most). */
async function allPages<T>(
  fetchPage: (cursor: string | undefined) => Promise<ApiList<T>>,
): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await fetchPage(cursor);
    all.push(...page.data);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return all;
}

function replaceItem<T extends { id: string }>(list: readonly T[], item: T): T[] {
  return list.some((entry) => entry.id === item.id)
    ? list.map((entry) => (entry.id === item.id ? item : entry))
    : [...list, item];
}

/** Applies accept/reject results to the item lists (accepted items replaced, rejected removed). */
function applyDecision(items: BrainItems, result: BrainDraftDecisionResult): BrainItems {
  const rejected = new Set(result.rejectedItemIds);
  const next = {
    service: items.service.filter((item) => !rejected.has(item.id)),
    offer: items.offer.filter((item) => !rejected.has(item.id)),
    audience: items.audience.filter((item) => !rejected.has(item.id)),
  };
  for (const item of result.acceptedItems) {
    if (item.kind === 'service') next.service = replaceItem(next.service, item);
    if (item.kind === 'offer') next.offer = replaceItem(next.offer, item);
    if (item.kind === 'audience') next.audience = replaceItem(next.audience, item);
  }
  return next;
}

/** The text for a failed Write with AI job (the job reports a code, never a message). */
function writeFailure(failureCode: string | null): string {
  if (failureCode === 'SERVICE_UNAVAILABLE') return 'AI is paused, our team has been notified.';
  return 'The AI could not write this. Try again.';
}

/**
 * The Business Brain (Week 2 plan days 8–9, D17): every field from the contract with its accepted
 * value and, apart, any pending AI draft; services, offers and audiences; Write with AI on the
 * fields that allow it; and the brochure upload with its confirm card.
 */
export function BrainPage() {
  const { business } = useBusiness();
  const api = useApi();
  const toast = useToast();
  const canEdit = hasPermission(business.role, 'drafts.write');
  const ai = useAiTask(business.id, { locale: business.locale, canRemember: canEdit });
  const [state, setState] = useState<PageState>({ status: 'loading' });

  const loadItems = useCallback(
    async (signal?: AbortSignal): Promise<BrainItems> => {
      const query = (cursor: string | undefined) => ({ limit: 100, ...(cursor ? { cursor } : {}) });
      const [service, offer, audience] = await Promise.all([
        allPages((c) => api.listBrainServices(business.id, query(c), signal)),
        allPages((c) => api.listBrainOffers(business.id, query(c), signal)),
        allPages((c) => api.listBrainAudiences(business.id, query(c), signal)),
      ]);
      return { service, offer, audience };
    },
    [api, business.id],
  );

  const fetchAll = useCallback(
    async (signal?: AbortSignal): Promise<PageState> => {
      try {
        const [brain, items] = await Promise.all([
          api.getBrain(business.id, signal),
          loadItems(signal),
        ]);
        return { status: 'ready', brain, items };
      } catch (error) {
        // A Brain of a newer layout does not match this page's contract: ask for a reload (D17).
        const outdated = error instanceof ApiRequestError && error.code === 'INVALID_RESPONSE';
        return {
          status: 'error',
          message: outdated
            ? 'The Business Brain was updated. Reload the page to see the latest version.'
            : describeError(error),
        };
      }
    },
    [api, business.id, loadItems],
  );

  const load = useCallback(() => {
    setState({ status: 'loading' });
    void fetchAll().then(setState);
  }, [fetchAll]);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAll(controller.signal).then((next) => {
      if (!controller.signal.aborted) setState(next);
    });
    return () => {
      controller.abort();
    };
  }, [fetchAll]);

  const setBrain = useCallback((brain: Brain) => {
    setState((current) => (current.status === 'ready' ? { ...current, brain } : current));
  }, []);

  const refreshBrain = useCallback(async () => {
    setBrain(await api.getBrain(business.id));
  }, [api, business.id, setBrain]);

  if (state.status === 'loading') {
    return (
      <>
        <PageHeader title="Business Brain" />
        <PageLoading label="Loading your Business Brain…" />
      </>
    );
  }
  if (state.status === 'error') {
    return (
      <>
        <PageHeader title="Business Brain" />
        <PageError message={state.message} onRetry={load} />
      </>
    );
  }

  const { brain, items } = state;

  async function saveField(
    _sectionId: string,
    key: string,
    value: Parameters<typeof toFieldPatchValue>[1],
  ) {
    if (!isBrainFieldKey(key)) return;
    const patch = toFieldPatchValue(brainFieldDefinition(key), value);
    // One changed field, keyed by its contract key (the computed key needs the cast).
    const body = { fields: { [key]: patch } } as UpdateBrainRequest;
    setBrain(await api.updateBrain(business.id, body));
  }

  async function decideDrafts(decision: DraftDecision, targets: DraftTarget[]) {
    // Always by ID, never `all: true`: only drafts this page shows may be decided (D17).
    const fieldDrafts = targets.flatMap((target) =>
      target.type === 'field' ? (fieldDraftId(brain, target.key) ?? []) : [],
    );
    const itemIds = targets.flatMap((target) => (target.type === 'item' ? [target.id] : []));
    const body = {
      ...(fieldDrafts.length > 0 ? { fieldDrafts } : {}),
      ...(itemIds.length > 0 ? { items: itemIds } : {}),
    };
    const decide = decision === 'accept' ? api.acceptBrainDrafts : api.rejectBrainDrafts;
    try {
      const result = await decide(business.id, body, newIdempotencyKey());
      setState((current) =>
        current.status === 'ready'
          ? { status: 'ready', brain: result.brain, items: applyDecision(current.items, result) }
          : current,
      );
    } catch (error) {
      // A draft replaced meanwhile: show the latest Brain, so the user decides what they see.
      if (moduleConflictReason(error) === 'draft_superseded') load();
      throw error;
    }
  }

  async function saveItem(kind: BrainItemKind, id: string | null, value: BrainItemValue) {
    let saved: ContractBrainItem;
    if (kind === 'service') {
      const body = toItemBody('service', value) as Parameters<typeof api.createBrainService>[1];
      saved = id
        ? await api.updateBrainService(business.id, id, body)
        : await api.createBrainService(business.id, body, newIdempotencyKey());
    } else if (kind === 'offer') {
      const body = toItemBody('offer', value) as Parameters<typeof api.createBrainOffer>[1];
      saved = id
        ? await api.updateBrainOffer(business.id, id, body)
        : await api.createBrainOffer(business.id, body, newIdempotencyKey());
    } else {
      const body = toItemBody('audience', value) as Parameters<typeof api.createBrainAudience>[1];
      saved = id
        ? await api.updateBrainAudience(business.id, id, body)
        : await api.createBrainAudience(business.id, body, newIdempotencyKey());
    }
    setState((current) => {
      if (current.status !== 'ready') return current;
      const next = { ...current.items };
      if (saved.kind === 'service') next.service = replaceItem(next.service, saved);
      if (saved.kind === 'offer') next.offer = replaceItem(next.offer, saved);
      if (saved.kind === 'audience') next.audience = replaceItem(next.audience, saved);
      return { ...current, items: next };
    });
  }

  async function deleteItem(kind: BrainItemKind, id: string) {
    if (kind === 'service') await api.deleteBrainService(business.id, id);
    if (kind === 'offer') await api.deleteBrainOffer(business.id, id);
    if (kind === 'audience') await api.deleteBrainAudience(business.id, id);
    setState((current) =>
      current.status === 'ready'
        ? {
            ...current,
            items: {
              ...current.items,
              [kind]: current.items[kind].filter((item) => item.id !== id),
            },
          }
        : current,
    );
    toast.show({ variant: 'success', title: 'Deleted. It can be restored for 30 days.' });
  }

  async function writeWithAi(
    _sectionId: string,
    key: string,
    instruction: string | undefined,
  ): Promise<WriteWithAiResult> {
    if (!isBrainFieldKey(key)) throw new UserFacingError('Write with AI is not offered here.');
    const jobId = await ai.run({ task: BRAIN_WRITE_TASK }, async (confirmed) => {
      try {
        const body = {
          ...(instruction ? { instruction } : {}),
          ...(confirmed ? { confirmed: true } : {}),
        };
        return (await api.writeBrainField(business.id, key, body, newIdempotencyKey())).jobId;
      } catch (error) {
        // Already writing this field: follow that job instead of starting another.
        const running =
          error instanceof ApiRequestError
            ? aiWriteInProgressDetailsSchema.safeParse(error.details)
            : null;
        if (running?.success) return running.data.jobId;
        throw error;
      }
    });
    if (jobId === undefined) throw new UserFacingError('Write with AI was cancelled.');
    const final = await waitForJob((signal) => api.getJob(business.id, jobId, signal));
    if (final.status === 'completed') {
      await refreshBrain();
      return final.job.draft ? 'drafted' : 'empty';
    }
    if (final.status === 'failed') throw new UserFacingError(writeFailure(final.job.failureCode));
    if (final.status === 'timed_out') {
      throw new UserFacingError(
        'This is taking longer than usual. The draft will appear here when it is ready.',
      );
    }
    if (final.status === 'error') throw final.error;
    throw new UserFacingError('The AI could not write this. Try again.');
  }

  return (
    <>
      <PageHeader
        title="Business Brain"
        description="What the AI knows about your business. AI drafts are only used after you accept them."
      />
      <div className="flex flex-col gap-6">
        <BrainEditor
          model={toBrainEditorModel(brain, items)}
          canEdit={canEdit}
          currency={business.currency}
          locale={business.locale}
          onSaveField={saveField}
          onDecideDrafts={decideDrafts}
          onSaveItem={saveItem}
          onDeleteItem={deleteItem}
          onWriteFieldWithAi={canEdit ? writeWithAi : undefined}
        />
        <BrochurePanel
          businessId={business.id}
          canEdit={canEdit}
          locale={business.locale}
          onSaved={(saved, addedItems) => {
            setBrain(saved);
            if (addedItems) {
              void loadItems().then((next) => {
                setState((current) =>
                  current.status === 'ready' ? { ...current, items: next } : current,
                );
              });
            }
          }}
        />
      </div>
      {ai.notice}
    </>
  );
}
