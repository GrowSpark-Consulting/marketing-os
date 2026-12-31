'use client';

import {
  hasPermission,
  SEGMENT_LIMITS,
  type ConsentChannel,
  type Segment,
  type SegmentPreview,
} from '@marketing-os/contracts';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AiMessage } from '@/components/ai/ai-message';
import { useBusiness } from '@/components/business/business-context';
import { PageError, PageLoading } from '@/components/business/page-states';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/page-header';
import { Select } from '@/components/ui/select';
import { TextField } from '@/components/ui/text-field';
import { useToast } from '@/components/ui/toast';
import { createSegmentsEndpoints } from '@/lib/api/endpoints-segments';
import { ApiRequestError, describeServerRefusal, validationIssues } from '@/lib/api/errors';
import { useApiData, useContentKey, useEndpoints, type DataState } from '@/lib/api/hooks';
import { formatNumber } from '@/lib/format';
import {
  countRules,
  emptyDraft,
  isGroup,
  LIMITS,
  newGroup,
  newRule,
  toDraft,
  toRules,
  type Draft,
  type DraftGroup,
  type DraftItem,
  type Match,
  type Names,
} from './model';
import { RuleEditor } from './rule-editor';
import { SuggestCard } from './suggest-card';
import { useSegmentNames } from './use-names';

const PREVIEW_DELAY_MS = 500;

/** Create a segment (no ID), or see and change one. */
export function SegmentPage({ segmentId }: { segmentId?: string | undefined }) {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const names = useSegmentNames(business.id);
  const saved = useApiData(segmentId === undefined ? null : `segment:${segmentId}`, (signal) =>
    api.getSegment(business.id, segmentId ?? '', signal),
  );
  const canChange = hasPermission(business.role, 'drafts.write');
  const states: DataState<unknown>[] =
    segmentId === undefined ? [names.state] : [names.state, saved.state];
  const failed = states.find((state) => state.status === 'error');
  const segment = saved.state.status === 'success' ? saved.state.data : null;
  const ready = names.state.status === 'success' && (segmentId === undefined || segment !== null);
  return (
    <>
      <PageHeader
        title={segment?.name ?? (segmentId === undefined ? 'New segment' : 'Segment')}
        description="A segment is a saved filter on your contacts. People join and leave it by themselves as they change."
        actions={
          <Link
            href={`/b/${business.id}/contacts/segments` as Route}
            className="text-body font-semibold text-brand underline"
          >
            All segments
          </Link>
        }
      />
      {failed !== undefined ? (
        <PageError
          message={describeServerRefusal(failed.error)}
          onRetry={() => {
            names.reload();
            saved.reload();
          }}
        />
      ) : !ready || names.state.status !== 'success' ? (
        <PageLoading label="Loading the segment…" />
      ) : segment === null && !canChange ? (
        <PageError message="Your role can see segments, but not create them." />
      ) : (
        <Builder names={names.state.data} segment={segment} canChange={canChange} />
      )}
    </>
  );
}

function hasReason(error: unknown, reason: string): boolean {
  if (!(error instanceof ApiRequestError)) return false;
  const { details } = error;
  return typeof details === 'object' && details !== null && 'reason' in details
    ? details.reason === reason
    : false;
}

function Builder({
  names,
  segment,
  canChange,
}: {
  names: Names;
  segment: Segment | null;
  canChange: boolean;
}) {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const router = useRouter();
  const toast = useToast();
  const keyFor = useContentKey();
  const [name, setName] = useState(segment?.name ?? '');
  const [draft, setDraft] = useState<Draft>(() =>
    segment === null ? emptyDraft() : toDraft(segment.rules),
  );
  const [tried, setTried] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [channel, setChannel] = useState<ConsentChannel | ''>('');
  const built = useMemo(() => toRules(draft, names), [draft, names]);
  const preview = usePreview(built.rules, channel);

  // The API's own word on a tag, choice or campaign that is gone, always about the rules on screen.
  const issues = new Map<string, string>();
  if (preview.state.status === 'error') {
    for (const { path, message } of validationIssues(preview.state.error)) {
      const key = built.keyAt.get(path);
      if (key !== undefined) issues.set(key, `${message}. Change or remove this rule.`);
    }
  }
  // Half a rule is no mistake while it is being filled in: only after a try to save.
  const problemOf = (key: string) => issues.get(key) ?? (tried ? built.problems.get(key) : undefined);

  const cleanName = name.trim();
  const changed =
    segment === null ||
    cleanName !== segment.name ||
    JSON.stringify(built.rules) !== JSON.stringify(segment.rules);

  async function save() {
    if (pending) return;
    setTried(true);
    const missing = cleanName === '' ? 'Give the segment a name.' : null;
    setNameError(missing);
    const { rules } = built;
    if (missing !== null || rules === null || issues.size > 0) return;
    setPending(true);
    try {
      const body = { name: cleanName, rules };
      if (segment === null) await api.createSegment(business.id, body, keyFor(body));
      else await api.updateSegment(business.id, segment.id, body);
      toast.show({ title: 'Segment saved', variant: 'success' });
      router.push(`/b/${business.id}/contacts/segments` as Route);
    } catch (error) {
      if (hasReason(error, 'segment_name_taken')) setNameError(describeServerRefusal(error));
      else {
        toast.show({
          title: 'The segment was not saved',
          description: describeServerRefusal(error),
          variant: 'danger',
        });
      }
      setPending(false);
    }
  }

  const missingParts = tried && (built.rules === null || issues.size > 0);
  return (
    <div className="flex flex-col gap-4">
      {canChange && (
        <SuggestCard
          businessId={business.id}
          onSuggestion={(idea) => {
            setDraft(toDraft(idea.rules));
            setTried(false);
            setName((current) => (current.trim() === '' ? idea.name : current));
          }}
        />
      )}
      {!canChange && (
        <p className="rounded-md bg-surface-subtle px-3 py-2 text-small text-fg-muted">
          Your role can see segments, but not change them.
        </p>
      )}
      {(segment?.issues.length ?? 0) > 0 && (
        <AiMessage tone="warning" title="This segment needs attention">
          It uses a tag, field, choice or campaign that is no longer there. Nothing can be sent to it
          until the marked rule is changed.
        </AiMessage>
      )}
      <Card className="flex flex-col gap-5">
        <TextField
          label="Name"
          required
          className="sm:max-w-md"
          maxLength={SEGMENT_LIMITS.nameMax}
          value={name}
          disabled={!canChange || pending}
          error={nameError}
          onChange={(event) => {
            setName(event.target.value);
            setNameError(null);
          }}
        />
        <RulesEditor
          draft={draft}
          names={names}
          disabled={!canChange || pending}
          problemOf={problemOf}
          onChange={setDraft}
        />
        {canChange && (
          <div className="flex flex-wrap items-center justify-end gap-3">
            {missingParts && (
              <p role="alert" className="text-small text-danger-fg">
                Finish the marked rules first.
              </p>
            )}
            <Button variant="primary" disabled={pending || !changed} onClick={() => void save()}>
              {pending ? 'Saving…' : 'Save segment'}
            </Button>
          </div>
        )}
      </Card>
      <PreviewCard
        rulesReady={built.rules !== null}
        preview={preview.state}
        channel={channel}
        onChannel={setChannel}
        onRetry={preview.reload}
      />
    </div>
  );
}

/** Counts the rules on screen, a moment after the last change. */
function usePreview(rules: Segment['rules'] | null, channel: ConsentChannel | '') {
  const { business } = useBusiness();
  const api = useEndpoints(createSegmentsEndpoints);
  const now = rules === null ? null : JSON.stringify([rules, channel]);
  const [asked, setAsked] = useState(now);
  useEffect(() => {
    const timer = setTimeout(() => {
      setAsked(now);
    }, PREVIEW_DELAY_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [now]);
  const { state, reload } = useApiData<SegmentPreview>(
    asked === null ? null : `segment-preview:${business.id}:${asked}`,
    (signal) => {
      const [body, by] = JSON.parse(asked ?? '') as [Segment['rules'], ConsentChannel | ''];
      return api.previewSegment(
        business.id,
        { rules: body, ...(by === '' ? {} : { channel: by }) },
        signal,
      );
    },
  );
  const current: DataState<SegmentPreview> = asked === now ? state : { status: 'loading' };
  return { state: current, reload };
}

// ---- The rules -----------------------------------------------------------------------------------------------

function MatchSelect({
  label,
  value,
  disabled,
  onChange,
}: {
  label: string;
  value: Match;
  disabled: boolean;
  onChange: (match: Match) => void;
}) {
  return (
    <Select
      label={label}
      className="sm:max-w-md"
      value={value}
      disabled={disabled}
      onChange={(event) => {
        onChange(event.target.value === 'any' ? 'any' : 'all');
      }}
    >
      <option value="all">All of these are true (AND)</option>
      <option value="any">At least one of these is true (OR)</option>
    </Select>
  );
}

function RulesEditor({
  draft,
  names,
  disabled,
  problemOf,
  onChange,
}: {
  draft: Draft;
  names: Names;
  disabled: boolean;
  problemOf: (key: string) => string | undefined;
  onChange: (draft: Draft) => void;
}) {
  // The Remove button goes with its rule: the focus moves on instead of getting lost.
  const addButton = useRef<HTMLButtonElement>(null);
  const setItem = (index: number, item: DraftItem | null) => {
    const items = draft.items.flatMap((old, i) => (i !== index ? [old] : item === null ? [] : [item]));
    onChange({ ...draft, items });
    if (item === null) addButton.current?.focus();
  };
  const add = (item: DraftItem) => {
    onChange({ ...draft, items: [...draft.items, item] });
  };
  const full = countRules(draft) >= LIMITS.rules;
  const noRoom = full || draft.items.length >= LIMITS.items;
  return (
    <div className="flex flex-col gap-3">
      <MatchSelect
        label="People are in this segment when"
        value={draft.match}
        disabled={disabled}
        onChange={(match) => {
          onChange({ ...draft, match });
        }}
      />
      {draft.items.map((item, i) =>
        isGroup(item) ? (
          <GroupEditor
            key={item.key}
            title={`Group ${String(i + 1)}`}
            group={item}
            names={names}
            disabled={disabled}
            full={full}
            problemOf={problemOf}
            onChange={(group) => {
              setItem(i, group);
            }}
          />
        ) : (
          <RuleEditor
            key={item.key}
            title={`Rule ${String(i + 1)}`}
            rule={item}
            names={names}
            disabled={disabled}
            problem={problemOf(item.key)}
            onChange={(rule) => {
              setItem(i, rule);
            }}
            onRemove={() => {
              setItem(i, null);
            }}
          />
        ),
      )}
      {!disabled && (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={addButton}
            disabled={noRoom}
            onClick={() => {
              add(newRule());
            }}
          >
            Add a rule
          </Button>
          <Button
            variant="subtle"
            disabled={noRoom}
            onClick={() => {
              add(newGroup());
            }}
          >
            Add a group of rules
          </Button>
        </div>
      )}
    </div>
  );
}

/** Rules that belong together. A group holds no further groups. */
function GroupEditor({
  title,
  group,
  names,
  disabled,
  full,
  problemOf,
  onChange,
}: {
  title: string;
  group: DraftGroup;
  names: Names;
  disabled: boolean;
  full: boolean;
  problemOf: (key: string) => string | undefined;
  onChange: (group: DraftGroup | null) => void;
}) {
  const addButton = useRef<HTMLButtonElement>(null);
  const problem = problemOf(group.key);
  return (
    <div
      role="group"
      aria-label={title}
      className="flex flex-col gap-3 rounded-md border border-stroke-strong bg-surface-subtle p-3"
    >
      <MatchSelect
        label={`${title}: true when`}
        value={group.match}
        disabled={disabled}
        onChange={(match) => {
          onChange({ ...group, match });
        }}
      />
      {group.rules.map((rule, i) => (
        <RuleEditor
          key={rule.key}
          title={`${title}, rule ${String(i + 1)}`}
          rule={rule}
          names={names}
          disabled={disabled}
          problem={problemOf(rule.key)}
          onChange={(next) => {
            onChange({ ...group, rules: group.rules.map((old) => (old === rule ? next : old)) });
          }}
          onRemove={() => {
            onChange({ ...group, rules: group.rules.filter((old) => old !== rule) });
            addButton.current?.focus();
          }}
        />
      ))}
      {problem !== undefined && <p className="text-small text-danger-fg">{problem}</p>}
      {!disabled && (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={addButton}
            size="sm"
            disabled={full || group.rules.length >= LIMITS.items}
            onClick={() => {
              onChange({ ...group, rules: [...group.rules, newRule()] });
            }}
          >
            Add a rule to {title.toLowerCase()}
          </Button>
          <Button
            size="sm"
            variant="subtle"
            onClick={() => {
              onChange(null);
            }}
          >
            Remove {title.toLowerCase()}
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- The preview ---------------------------------------------------------------------------------------------

const EXCLUDED = {
  no_phone: 'have no phone number',
  no_email: 'have no email address',
  no_consent: 'never gave permission',
  withdrawn: 'took their permission back',
  not_found: 'are no longer there',
} as const;

function PreviewCard({
  rulesReady,
  preview,
  channel,
  onChannel,
  onRetry,
}: {
  rulesReady: boolean;
  preview: DataState<SegmentPreview>;
  channel: ConsentChannel | '';
  onChannel: (channel: ConsentChannel | '') => void;
  onRetry: () => void;
}) {
  const { business } = useBusiness();
  const number = (n: number) => formatNumber(n, business.locale);
  const people = (n: number) => `${number(n)} ${n === 1 ? 'person' : 'people'}`;
  const data = rulesReady && preview.status === 'success' ? preview.data : null;
  const reach = data?.reachable ?? null;
  const excluded = Object.entries(reach?.excluded ?? {}) as [keyof typeof EXCLUDED, number][];
  const broken =
    preview.status === 'error' && validationIssues(preview.error).length > 0
      ? 'Change the marked rule to see who is in this segment.'
      : null;
  return (
    <Card>
      <CardHeader title="Who is in it now" description="Counted again after every change." />
      <Select
        label="Check who may get a message on"
        className="mb-3 sm:max-w-64"
        value={channel}
        onChange={(event) => {
          const { value } = event.target;
          onChannel(value === 'whatsapp' || value === 'email' ? value : '');
        }}
      >
        <option value="">No channel</option>
        <option value="whatsapp">WhatsApp</option>
        <option value="email">Email</option>
      </Select>
      <div role="status" aria-label="Preview" className="text-body text-fg">
        {!rulesReady && <p className="text-fg-subtle">Finish the rules to see how many people match.</p>}
        {rulesReady && preview.status === 'loading' && <p className="text-fg-subtle">Counting…</p>}
        {rulesReady && preview.status === 'error' && (
          <p>{broken ?? describeServerRefusal(preview.error)}</p>
        )}
        {data !== null && (
          <>
            <p className="text-subtitle font-semibold">{people(data.count)}</p>
            {reach !== null && (
              <p>
                {people(reach.allowed)} can get {reach.channel === 'email' ? 'an email' : 'a WhatsApp message'}.
                {excluded.length > 0 &&
                  ` Left out: ${excluded.map(([why, n]) => `${number(n)} ${EXCLUDED[why]}`).join(', ')}.`}
              </p>
            )}
          </>
        )}
      </div>
      {rulesReady && preview.status === 'error' && broken === null && (
        <Button size="sm" className="mt-2" onClick={onRetry}>
          Try again
        </Button>
      )}
      {data !== null && data.contacts.length > 0 && (
        <>
          <h3 className="mt-3 text-body font-semibold text-fg">
            {data.count > data.contacts.length ? `The newest ${number(data.contacts.length)}` : 'All of them'}
          </h3>
          <ul className="mt-1 divide-y divide-stroke text-body">
            {data.contacts.map((contact) => (
              <li key={contact.id} className="flex flex-wrap gap-x-3 py-1.5">
                <Link
                  href={`/b/${business.id}/contacts/${contact.id}` as Route}
                  className="font-semibold text-brand hover:underline"
                >
                  {contact.name ?? contact.phone ?? contact.email ?? 'No name'}
                </Link>
                {contact.city !== null && <span className="text-fg-subtle">{contact.city}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}
