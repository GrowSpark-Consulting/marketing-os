'use client';

import { APPROVAL_STATUSES, type Approval, type ApprovalStatus } from '@marketing-os/contracts';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ApprovalsInbox,
  type ApprovalItem,
  type ApprovalsInboxState,
} from '@/components/approvals';
import { useBusiness } from '@/components/business/business-context';
import type { BadgeTone } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast';
import { approvalConflict, campaignConflictReason, describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';

const STATUS_LABEL: Record<ApprovalStatus, string> = {
  pending: 'Pending',
  approved: 'Approved',
  rejected: 'Rejected',
  expired: 'Expired',
  cancelled: 'Cancelled',
};

const STATUS_TONE: Record<ApprovalStatus, BadgeTone> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'danger',
  expired: 'neutral',
  cancelled: 'neutral',
};

const STATUS_OPTIONS: readonly { value: string; label: string }[] = [
  { value: '', label: 'All statuses' },
  ...APPROVAL_STATUSES.map((status) => ({ value: status, label: STATUS_LABEL[status] })),
];

function toApprovalItem(approval: Approval, currentUserId: string, role: string): ApprovalItem {
  const canDecide = role === 'owner' || role === 'admin';
  const canCancel = canDecide || approval.requestedBy.userId === currentUserId;
  return {
    id: approval.id,
    title: approval.title,
    summary: approval.summary,
    isPending: approval.status === 'pending',
    // Closed by the server, not by a person.
    statusLabel:
      approval.stale === true ? 'Changed since it was sent' : STATUS_LABEL[approval.status],
    statusTone: STATUS_TONE[approval.status],
    metaLines: approval.details,
    reason: approval.reason,
    decisionNote: approval.decisionNote,
    requestedBy: approval.requestedBy.name ?? approval.requestedBy.type,
    createdAt: approval.createdAt,
    canDecide,
    canCancel,
  };
}

/** The Approvals inbox. The approval a link names is always listed, before the others like it. */
export function ApprovalsPage({ approvalId = null }: { approvalId?: string | null }) {
  const { business, me } = useBusiness();
  const api = useApi();
  const { show: showToast } = useToast();

  const [statusFilter, setStatusFilter] = useState<string>('');
  const [approvals, setApprovals] = useState<readonly Approval[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'success'>('loading');
  const [loadError, setLoadError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [itemError, setItemError] = useState<{ id: string; message: string } | null>(null);

  /** The linked approval as it was loaded; it may be on a later page of the list. */
  const [linked, setLinked] = useState<Approval | null>(null);
  const [linkFailed, setLinkFailed] = useState<string | null>(null);

  // Keeps one Idempotency-Key per pending user action so retries reuse the same key.
  const actionKeyRef = useRef<{ action: string; key: string } | null>(null);

  const keyFor = (action: string) => {
    if (actionKeyRef.current?.action === action) return actionKeyRef.current.key;
    const key = crypto.randomUUID();
    actionKeyRef.current = { action, key };
    return key;
  };

  const loadPage = useCallback(
    async (cursor?: string) => {
      const isMore = cursor !== undefined;
      if (isMore) setLoadingMore(true);
      else setLoadState('loading');

      try {
        const filter = statusFilter ? (statusFilter as ApprovalStatus) : undefined;
        const result = await api.listApprovals(business.id, {
          ...(cursor ? { cursor } : {}),
          ...(filter ? { status: filter } : {}),
        });
        setApprovals((prev) => (isMore ? [...prev, ...result.data] : result.data));
        setNextCursor(result.nextCursor);
        setLoadState('success');
      } catch (error) {
        if (isMore) {
          showToast({ variant: 'danger', title: describeError(error) });
        } else {
          setLoadError(describeError(error));
          setLoadState('error');
        }
      } finally {
        if (isMore) setLoadingMore(false);
      }
    },
    [api, business.id, statusFilter, showToast],
  );

  useEffect(() => {
    let cancelled = false;
    const filter = statusFilter ? (statusFilter as ApprovalStatus) : undefined;
    api
      .listApprovals(business.id, { ...(filter ? { status: filter } : {}) })
      .then((result) => {
        if (cancelled) return;
        setApprovals(result.data);
        setNextCursor(result.nextCursor);
        setLoadState('success');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoadError(describeError(error));
        setLoadState('error');
      });
    return () => {
      cancelled = true;
    };
  }, [api, business.id, statusFilter]);

  useEffect(() => {
    if (approvalId === null) return;
    let cancelled = false;
    api.getApproval(business.id, approvalId).then(
      (approval) => {
        if (!cancelled) setLinked(approval);
      },
      (error: unknown) => {
        if (!cancelled) setLinkFailed(describeError(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, business.id, approvalId]);

  /** An approval that changed, wherever it is shown. */
  function showLatest(latest: Approval) {
    setApprovals((prev) => prev.map((item) => (item.id === latest.id ? latest : item)));
    setLinked((prev) => (prev?.id === latest.id ? latest : prev));
  }

  async function refreshItem(id: string) {
    try {
      showLatest(await api.getApproval(business.id, id));
    } catch {
      void loadPage();
    }
  }

  async function runDecision(
    id: string,
    action: 'approve' | 'reject' | 'cancel',
    run: (idempotencyKey: string) => Promise<Approval>,
    successTitle: string,
  ) {
    if (submittingId !== null) return;
    setSubmittingId(id);
    setItemError(null);
    const idempotencyKey = keyFor(`${action}:${id}`);

    try {
      const updated = await run(idempotencyKey);
      actionKeyRef.current = null;
      showLatest(updated);
      showToast({ variant: 'success', title: successTitle });
    } catch (error) {
      const message = describeError(error);
      setItemError({ id, message });
      showToast({ variant: 'danger', title: message });
      if (approvalConflict(error) || campaignConflictReason(error) === 'draft_changed') {
        actionKeyRef.current = null;
        void refreshItem(id);
      }
    } finally {
      setSubmittingId(null);
    }
  }

  // With a filter on, the list is what the filter says.
  const first = statusFilter === '' ? linked : null;
  const listed =
    first === null ? approvals : [first, ...approvals.filter((item) => item.id !== first.id)];
  const inboxState: ApprovalsInboxState =
    loadState === 'loading'
      ? { status: 'loading' }
      : loadState === 'error'
        ? { status: 'error', message: loadError }
        : {
            status: 'success',
            items: listed.map((item) => toApprovalItem(item, me.user.id, business.role)),
          };

  return (
    <>
      {linkFailed !== null && (
        <p role="alert" className="mb-4 text-body text-danger-fg">
          The approval of this link cannot be shown. {linkFailed}
        </p>
      )}
      <ApprovalsInbox
        state={inboxState}
        business={{ locale: business.locale, timezone: business.timezone }}
        submittingId={submittingId}
        requireRejectNote
        itemError={itemError}
        statusFilter={statusFilter}
        statusOptions={STATUS_OPTIONS}
        onStatusFilterChange={(value) => {
          setStatusFilter(value);
        }}
        onApprove={(id) => {
          void runDecision(
            id,
            'approve',
            (key) => api.approveApproval(business.id, id, {}, key),
            'Approval approved',
          );
        }}
        onReject={(id, note) => {
          if (note.length < 1 || note.length > 1000) {
            setItemError({ id, message: 'Rejection note must be between 1 and 1,000 characters.' });
            return;
          }
          void runDecision(
            id,
            'reject',
            (key) => api.rejectApproval(business.id, id, { note }, key),
            'Approval rejected',
          );
        }}
        onCancel={(id) => {
          void runDecision(
            id,
            'cancel',
            (key) => api.cancelApproval(business.id, id, key),
            'Approval cancelled',
          );
        }}
        onRetry={() => {
          void loadPage();
        }}
        hasMore={nextCursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => {
          if (nextCursor) void loadPage(nextCursor);
        }}
      />
    </>
  );
}
