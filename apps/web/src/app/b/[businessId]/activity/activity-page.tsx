'use client';

import type { ActivityEntry, ActorType, ListActivityQuery } from '@marketing-os/contracts';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityLog,
  type ActivityFilterOption,
  type ActivityItem,
  type ActivityLogState,
} from '@/components/activity';
import { useBusiness } from '@/components/business/business-context';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { describeError } from '@/lib/api/errors';
import { useApi } from '@/lib/api/hooks';
import { businessDateToUtcIso } from './activity-date';

const ACTOR_FILTER_OPTIONS: readonly ActivityFilterOption[] = [
  { value: '', label: 'All actors' },
  { value: 'user', label: 'Members' },
  { value: 'ai', label: 'AI Assistant' },
  { value: 'system', label: 'System' },
];

function formatMetadata(metadata: Record<string, unknown>): string | undefined {
  const entries = Object.entries(metadata);
  if (entries.length === 0) return undefined;
  return entries.map(([key, value]) => `${key}: ${JSON.stringify(value)}`).join(' · ');
}

function toActivityItem(entry: ActivityEntry): ActivityItem {
  return {
    id: entry.id,
    actorLabel: entry.actor.name ?? entry.actor.type,
    action: entry.action,
    targetLabel: entry.entity ? `${entry.entity.type} (${entry.entity.id})` : undefined,
    reason: entry.reason,
    metadataText: formatMetadata(entry.metadata),
    requestId: entry.requestId,
    createdAt: entry.createdAt,
  };
}

export function ActivityPage() {
  const { business } = useBusiness();
  const api = useApi();
  const { show: showToast } = useToast();

  const [actorType, setActorType] = useState('');
  const [actionFilter, setActionFilter] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [entityIdFilter, setEntityIdFilter] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [entries, setEntries] = useState<readonly ActivityEntry[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadState, setLoadState] = useState<'loading' | 'error' | 'success'>('loading');
  const [loadError, setLoadError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);

  const loadPage = useCallback(
    async (cursor?: string) => {
      const isMore = cursor !== undefined;
      if (isMore) setLoadingMore(true);
      else setLoadState('loading');

      const fromIso = fromDate ? businessDateToUtcIso(fromDate, business.timezone, 0) : undefined;
      const toIso = toDate ? businessDateToUtcIso(toDate, business.timezone, 1) : undefined;
      const trimmedAction = actionFilter.trim();
      const trimmedEntityType = entityTypeFilter.trim();
      const trimmedEntityId = entityIdFilter.trim();

      const query: ListActivityQuery = {
        ...(cursor ? { cursor } : {}),
        ...(actorType ? { actorType: actorType as ActorType } : {}),
        ...(trimmedAction ? { action: trimmedAction } : {}),
        ...(trimmedEntityType ? { entityType: trimmedEntityType } : {}),
        ...(trimmedEntityId && trimmedEntityType ? { entityId: trimmedEntityId } : {}),
        ...(fromIso ? { from: fromIso } : {}),
        ...(toIso ? { to: toIso } : {}),
      };

      try {
        const result = await api.listActivity(business.id, query);
        setEntries((prev) => (isMore ? [...prev, ...result.data] : result.data));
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
    [
      api,
      business.id,
      business.timezone,
      actorType,
      actionFilter,
      entityTypeFilter,
      entityIdFilter,
      fromDate,
      toDate,
      showToast,
    ],
  );

  useEffect(() => {
    let cancelled = false;
    const fromIso = fromDate ? businessDateToUtcIso(fromDate, business.timezone, 0) : undefined;
    const toIso = toDate ? businessDateToUtcIso(toDate, business.timezone, 1) : undefined;
    const trimmedAction = actionFilter.trim();
    const trimmedEntityType = entityTypeFilter.trim();
    const trimmedEntityId = entityIdFilter.trim();
    const query: ListActivityQuery = {
      ...(actorType ? { actorType: actorType as ActorType } : {}),
      ...(trimmedAction ? { action: trimmedAction } : {}),
      ...(trimmedEntityType ? { entityType: trimmedEntityType } : {}),
      ...(trimmedEntityId && trimmedEntityType ? { entityId: trimmedEntityId } : {}),
      ...(fromIso ? { from: fromIso } : {}),
      ...(toIso ? { to: toIso } : {}),
    };
    api
      .listActivity(business.id, query)
      .then((result) => {
        if (cancelled) return;
        setEntries(result.data);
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
  }, [
    api,
    business.id,
    business.timezone,
    actorType,
    actionFilter,
    entityTypeFilter,
    entityIdFilter,
    fromDate,
    toDate,
  ]);

  const logState: ActivityLogState =
    loadState === 'loading'
      ? { status: 'loading' }
      : loadState === 'error'
        ? { status: 'error', message: loadError }
        : { status: 'success', items: entries.map(toActivityItem) };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
          <TextField
            label="Action"
            value={actionFilter}
            placeholder="e.g. member.invited"
            onChange={(event) => {
              setActionFilter(event.target.value);
            }}
          />
          <TextField
            label="Entity type"
            value={entityTypeFilter}
            placeholder="e.g. approval"
            onChange={(event) => {
              setEntityTypeFilter(event.target.value);
            }}
          />
          <TextField
            label="Entity ID"
            value={entityIdFilter}
            disabled={entityTypeFilter.trim() === ''}
            placeholder="Requires entity type"
            onChange={(event) => {
              setEntityIdFilter(event.target.value);
            }}
          />
          <TextField
            label="From date"
            type="date"
            value={fromDate}
            onChange={(event) => {
              setFromDate(event.target.value);
            }}
          />
          <TextField
            label="To date"
            type="date"
            value={toDate}
            onChange={(event) => {
              setToDate(event.target.value);
            }}
          />
        </div>
        {(actionFilter ||
          entityTypeFilter ||
          entityIdFilter ||
          fromDate ||
          toDate ||
          actorType) && (
          <div className="mt-3">
            <Button
              size="sm"
              variant="subtle"
              onClick={() => {
                setActorType('');
                setActionFilter('');
                setEntityTypeFilter('');
                setEntityIdFilter('');
                setFromDate('');
                setToDate('');
              }}
            >
              Clear filters
            </Button>
          </div>
        )}
      </Card>

      <ActivityLog
        state={logState}
        business={{ locale: business.locale, timezone: business.timezone }}
        filters={ACTOR_FILTER_OPTIONS}
        selectedFilter={actorType}
        onFilterChange={setActorType}
        onRetry={() => {
          void loadPage();
        }}
        hasMore={nextCursor !== null}
        loadingMore={loadingMore}
        onLoadMore={() => {
          if (nextCursor) void loadPage(nextCursor);
        }}
      />
    </div>
  );
}
