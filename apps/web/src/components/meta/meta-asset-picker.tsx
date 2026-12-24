'use client';

import { useId, useMemo, useState } from 'react';
import { usePendingAction } from '@/components/brain/use-pending-action';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Chip, ChipGroup } from '@/components/ui/chip';
import { EmptyState } from '@/components/ui/empty-state';
import { Modal } from '@/components/ui/modal';
import { Skeleton, SkeletonGroup } from '@/components/ui/skeleton';
import { TextField } from '@/components/ui/text-field';
import {
  ALL_ASSETS,
  clearKind,
  filterAssets,
  selectionChange,
  selectionSummary,
  toggleAsset,
  type AssetFilter,
  type MetaAsset,
  type MetaAssetKindOption,
} from './meta-model';

export type MetaAssetsState =
  | { status: 'loading' }
  | { status: 'error'; message: string; onRetry: () => void }
  /** The API refused (403): the role, or a Facebook permission that is missing. */
  | { status: 'denied'; message: string }
  | { status: 'ready'; assets: readonly MetaAsset[] };

export type MetaAssetPickerProps = {
  state: MetaAssetsState;
  /** The kinds to offer, in order. Kinds Facebook shared nothing for show an empty note. */
  kinds: readonly MetaAssetKindOption[];
  /** IDs saved on the server. The picker never treats its own choice as saved. */
  saved: readonly string[];
  /** Owner only (connected accounts, D2). Others see what is saved, read-only. */
  canEdit: boolean;
  /** Saves the chosen IDs. Resolves once the API confirms; the parent then passes `saved`. */
  onSave: (ids: readonly string[]) => Promise<void>;
  /** Reconnect, to share more with Marketing OS on Facebook. */
  onReconnect?: (() => void) | undefined;
  locale: string;
};

/** Choose which of the shared ad accounts, Pages and Instagram accounts Marketing OS uses. */
/** One key per saved set, whatever the order the parent passes it in. */
const savedKey = (ids: readonly string[]) => [...ids].sort().join('|');

export function MetaAssetPicker(props: MetaAssetPickerProps) {
  const { state } = props;
  // Kept here: the body below starts afresh when the saved list changes.
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const key = savedKey(props.saved);
  return (
    <Card aria-labelledby="meta-assets-title" className="flex flex-col gap-4">
      <CardHeader
        className="mb-0"
        title={<span id="meta-assets-title">Accounts Marketing OS uses</span>}
        description="Facebook shared these with Marketing OS when you connected. Choose the ones to work with."
      />
      {state.status === 'loading' && (
        <SkeletonGroup label="Loading your Facebook accounts…" className="flex flex-col gap-2">
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
          <Skeleton className="h-10 w-full" />
        </SkeletonGroup>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="text-body text-danger-fg">
            {state.message}
          </p>
          <Button onClick={state.onRetry}>Try again</Button>
        </div>
      )}
      {state.status === 'denied' && (
        <p role="alert" className="text-body text-danger-fg">
          {state.message}
        </p>
      )}
      {state.status === 'ready' && (
        // A new saved list (after a save, or another tab) starts a fresh draft.
        <PickerBody
          key={key}
          {...props}
          assets={state.assets}
          justSaved={savedNotice === key}
          onSaved={(ids) => {
            setSavedNotice(savedKey(ids));
          }}
          onEdited={() => {
            setSavedNotice(null);
          }}
        />
      )}
    </Card>
  );
}

function PickerBody({
  assets,
  kinds,
  saved,
  canEdit,
  onSave,
  onReconnect,
  locale,
  justSaved,
  onSaved,
  onEdited,
}: Omit<MetaAssetPickerProps, 'state'> & {
  assets: readonly MetaAsset[];
  justSaved: boolean;
  onSaved: (ids: readonly string[]) => void;
  onEdited: () => void;
}) {
  const savedSet = useMemo(() => new Set(saved), [saved]);
  const [selected, setSelected] = useState<ReadonlySet<string>>(savedSet);
  const [filter, setFilter] = useState<AssetFilter>(ALL_ASSETS);
  const [reviewing, setReviewing] = useState(false);

  const offered = assets.filter((asset) => kinds.some((option) => option.kind === asset.kind));
  const change = selectionChange(offered, savedSet, selected);
  const dirty = change.added.length > 0 || change.removed.length > 0;
  const chosen = offered.filter((asset) => selected.has(asset.id));

  if (offered.length === 0) {
    return (
      <EmptyState
        title="Facebook shared nothing to use yet"
        description="Reconnect and choose your business, ad accounts and Pages in Facebook’s window."
        action={
          canEdit && onReconnect ? <Button onClick={onReconnect}>Reconnect</Button> : undefined
        }
      />
    );
  }

  if (!canEdit) {
    const inUse = offered.filter((asset) => savedSet.has(asset.id));
    return (
      <div className="flex flex-col gap-2">
        <p className="text-body text-fg-muted">Only an Owner can change these.</p>
        {inUse.length === 0 ? (
          <p className="text-body text-fg-muted">None chosen yet.</p>
        ) : (
          <ul aria-label="In use" className="flex flex-col gap-1">
            {inUse.map((asset) => (
              <li key={asset.id} className="text-body text-fg">
                {asset.name}{' '}
                <span className="text-caption text-fg-subtle">
                  {kinds.find((option) => option.kind === asset.kind)?.singular}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  const visible = filterAssets(offered, filter);
  const toggle = (asset: MetaAsset) => {
    onEdited();
    setSelected((current) => toggleAsset(current, asset, offered, kinds));
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-end">
        <TextField
          label="Search"
          type="search"
          placeholder="Name or ID"
          value={filter.query}
          onChange={(event) => {
            setFilter((current) => ({ ...current, query: event.target.value }));
          }}
          className="md:w-72"
        />
        <ChipGroup label="Show">
          <Chip
            label="All"
            selected={filter.kind === 'all'}
            onSelectedChange={() => {
              setFilter((current) => ({ ...current, kind: 'all' }));
            }}
          />
          {kinds.map((option) => (
            <Chip
              key={option.kind}
              label={option.label}
              selected={filter.kind === option.kind}
              onSelectedChange={() => {
                setFilter((current) => ({ ...current, kind: option.kind }));
              }}
            />
          ))}
        </ChipGroup>
      </div>

      {kinds.map((option) => {
        if (filter.kind !== 'all' && filter.kind !== option.kind) return null;
        const ofKind = offered.filter((asset) => asset.kind === option.kind);
        const shown = visible.filter((asset) => asset.kind === option.kind);
        return (
          <AssetGroup
            key={option.kind}
            option={option}
            total={ofKind.length}
            shown={shown}
            selected={selected}
            chosen={ofKind.filter((asset) => selected.has(asset.id)).length}
            searching={filter.query.trim() !== ''}
            onToggle={toggle}
            onClear={() => {
              onEdited();
              setSelected((current) => clearKind(current, option.kind, offered));
            }}
          />
        );
      })}

      <div className="flex flex-col gap-3 rounded-md bg-surface-subtle p-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-body text-fg" aria-live="polite">
          <span className="font-semibold">Selected:</span> {selectionSummary(chosen, kinds, locale)}
          {dirty && <span className="text-fg-subtle"> (not saved)</span>}
          {justSaved && !dirty && (
            <span role="status" className="text-success">
              {' '}
              Saved.
            </span>
          )}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            variant="subtle"
            disabled={!dirty}
            onClick={() => {
              setSelected(savedSet);
            }}
          >
            Undo changes
          </Button>
          <Button
            variant="primary"
            disabled={!dirty}
            onClick={() => {
              setReviewing(true);
            }}
          >
            Review and save
          </Button>
        </div>
      </div>

      <ReviewDialog
        open={reviewing}
        onOpenChange={setReviewing}
        added={change.added}
        removed={change.removed}
        kept={change.kept}
        kinds={kinds}
        onSave={async () => {
          const ids = offered.filter((asset) => selected.has(asset.id)).map((asset) => asset.id);
          await onSave(ids);
          onSaved(ids);
        }}
      />
    </div>
  );
}

function AssetGroup({
  option,
  total,
  shown,
  selected,
  chosen,
  searching,
  onToggle,
  onClear,
}: {
  option: MetaAssetKindOption;
  total: number;
  shown: readonly MetaAsset[];
  selected: ReadonlySet<string>;
  /** How many of this kind are ticked. */
  chosen: number;
  searching: boolean;
  onToggle: (asset: MetaAsset) => void;
  onClear: () => void;
}) {
  const name = `asset-${option.kind}`;
  const idPrefix = useId();
  // At the limit the other boxes are off, so a tick never silently does nothing.
  const full = option.multiple && option.maxSelected !== undefined && chosen >= option.maxSelected;
  return (
    <fieldset className="flex min-w-0 flex-col gap-2">
      <legend className="text-body font-semibold text-fg">
        {option.label}
        <span className="ms-2 text-caption font-normal text-fg-subtle">
          {!option.multiple
            ? 'Choose one'
            : option.maxSelected === undefined
              ? 'Choose any'
              : `Choose up to ${String(option.maxSelected)}`}
        </span>
        {full && (
          <span className="ms-2 text-caption font-normal text-fg-subtle">
            Untick one to choose another.
          </span>
        )}
      </legend>
      {total === 0 ? (
        <p className="text-body text-fg-muted">
          Facebook did not share any {option.label.toLowerCase()} with Marketing OS.
        </p>
      ) : shown.length === 0 ? (
        <p className="text-body text-fg-muted">
          {searching ? 'No matches.' : `No ${option.label.toLowerCase()}.`}
        </p>
      ) : (
        <ul className="flex flex-col gap-1">
          {!option.multiple && (
            // A ticked radio cannot be unticked from the keyboard, so "none" is a choice of its own.
            <li>
              <label className="flex min-w-0 items-center gap-3 rounded-md p-2 hover:bg-surface-subtle">
                <input
                  type="radio"
                  name={name}
                  checked={chosen === 0}
                  onChange={onClear}
                  className="size-4 shrink-0 accent-brand"
                />
                <span className="text-body text-fg">No {option.singular.toLowerCase()}</span>
              </label>
            </li>
          )}
          {shown.map((asset) => {
            const unavailable = asset.unavailableReason !== null;
            const checked = selected.has(asset.id);
            const nameId = `${idPrefix}-${asset.id}-name`;
            const notesId = `${idPrefix}-${asset.id}-notes`;
            return (
              <li key={asset.id}>
                <label
                  className={`flex min-w-0 items-start gap-3 rounded-md p-2 ${unavailable && !checked ? 'opacity-70' : 'hover:bg-surface-subtle'}`}
                >
                  <input
                    type={option.multiple ? 'checkbox' : 'radio'}
                    name={option.multiple ? undefined : name}
                    checked={checked}
                    aria-labelledby={nameId}
                    aria-describedby={notesId}
                    // An unavailable asset that is already chosen can still be cleared.
                    disabled={(unavailable || full) && !checked}
                    onChange={() => {
                      onToggle(asset);
                    }}
                    className="mt-1 size-4 shrink-0 accent-brand"
                  />
                  <span className="flex min-w-0 flex-col">
                    <span id={nameId} className="break-words text-body text-fg">
                      {asset.name}
                    </span>
                    <span id={notesId} className="flex flex-col">
                      <span className="break-all text-caption text-fg-subtle">
                        {asset.externalId ?? asset.id}
                        {asset.detail ? ` · ${asset.detail}` : ''}
                      </span>
                      {asset.unavailableReason && (
                        <span className="text-caption text-danger-fg">
                          {asset.unavailableReason}
                        </span>
                      )}
                      {asset.warning && (
                        <span className="text-caption text-warning-fg">{asset.warning}</span>
                      )}
                    </span>
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
    </fieldset>
  );
}

function ReviewDialog({
  open,
  onOpenChange,
  added,
  removed,
  kept,
  kinds,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  added: readonly MetaAsset[];
  removed: readonly MetaAsset[];
  kept: readonly MetaAsset[];
  kinds: readonly MetaAssetKindOption[];
  onSave: () => Promise<void>;
}) {
  const action = usePendingAction();
  const close = (next: boolean) => {
    if (action.pending) return;
    action.clearError();
    onOpenChange(next);
  };
  return (
    <Modal
      open={open}
      onOpenChange={close}
      title="Save the accounts Marketing OS uses?"
      description="Ads, lead forms and posts in Marketing OS will use only the accounts below."
      footer={
        <>
          <Button
            variant="subtle"
            disabled={action.pending}
            onClick={() => {
              close(false);
            }}
          >
            Keep editing
          </Button>
          <Button
            variant="primary"
            disabled={action.pending}
            onClick={() => {
              void action.run(onSave).then((done) => {
                if (done) onOpenChange(false);
              });
            }}
          >
            {action.pending ? 'Saving…' : action.error ? 'Try again' : 'Save'}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ChangeList title="Start using" assets={added} kinds={kinds} tone="success" />
        <ChangeList title="Stop using" assets={removed} kinds={kinds} tone="danger" />
        <ChangeList title="Keep using" assets={kept} kinds={kinds} tone="neutral" />
        {action.error && (
          <p role="alert" className="text-body text-danger-fg">
            Not saved. {action.error}
          </p>
        )}
      </div>
    </Modal>
  );
}

function ChangeList({
  title,
  assets,
  kinds,
  tone,
}: {
  title: string;
  assets: readonly MetaAsset[];
  kinds: readonly MetaAssetKindOption[];
  tone: 'success' | 'danger' | 'neutral';
}) {
  const headingId = useId();
  if (assets.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h3 id={headingId} className="text-body font-semibold text-fg">
        {title}
      </h3>
      <ul className="flex flex-col gap-1">
        {assets.map((asset) => (
          <li key={asset.id} className="flex flex-wrap items-center gap-2 text-body text-fg">
            <Badge tone={tone}>
              {kinds.find((option) => option.kind === asset.kind)?.singular ?? asset.kind}
            </Badge>
            <span className="min-w-0 break-words">{asset.name}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
