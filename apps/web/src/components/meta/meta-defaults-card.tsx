'use client';

import {
  type ConnectedAsset,
  type MetaDefaults,
  type UpdateMetaDefaultsRequest,
} from '@marketing-os/contracts';
import { useId, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardHeader } from '@/components/ui/card';
import { Select } from '@/components/ui/select';
import { describeError, issueTextAt } from '@/lib/api/errors';

export type MetaDefaultsState =
  | { status: 'loading' }
  /** Not loaded: nothing can be saved, because saving replaces both defaults. */
  | { status: 'error'; message: string }
  | { status: 'ready'; defaults: MetaDefaults };

export type MetaDefaultsCardProps = {
  state: MetaDefaultsState;
  assets: readonly ConnectedAsset[];
  /** Owner or Admin (`business.settings`); no recent sign-in is needed. */
  canEdit: boolean;
  /** The connection is `active` or `expiring`; otherwise the API refuses a change (409). */
  connectionUsable: boolean;
  /** Saves both. Resolves once the API confirms; the parent then passes the saved defaults. */
  onSave: (defaults: UpdateMetaDefaultsRequest) => Promise<void>;
  /** Loads the saved defaults again after an error. */
  onRetry: () => void;
};

const FIELDS = [
  { key: 'adAccountId', kind: 'ad_account', label: 'Default ad account' },
  { key: 'pageId', kind: 'page', label: 'Default Facebook Page' },
] as const;

/** The default ad account and Page, chosen among the accounts Marketing OS already uses (D23). */
export function MetaDefaultsCard(props: MetaDefaultsCardProps) {
  const { state, assets } = props;
  const titleId = useId();
  const selectable = assets.filter((asset) => asset.selected && asset.usable);
  if (!selectable.some((asset) => asset.kind === 'ad_account' || asset.kind === 'page')) {
    return null;
  }
  return (
    <Card className="flex flex-col gap-4" aria-labelledby={titleId}>
      <CardHeader
        className="mb-0"
        title={<span id={titleId}>Default accounts</span>}
        description="Used automatically when creating a new campaign."
      />
      {state.status === 'loading' && (
        <p role="status" className="text-body text-fg-muted">
          Loading your default accounts…
        </p>
      )}
      {state.status === 'error' && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="text-body text-danger-fg">
            Your default accounts could not be loaded. {state.message}
          </p>
          <Button onClick={props.onRetry}>Try again</Button>
        </div>
      )}
      {state.status === 'ready' && (
        <DefaultsForm {...props} selectable={selectable} saved={state.defaults} />
      )}
    </Card>
  );
}

function DefaultsForm({
  selectable,
  saved,
  canEdit,
  connectionUsable,
  onSave,
}: MetaDefaultsCardProps & { selectable: readonly ConnectedAsset[]; saved: MetaDefaults }) {
  /** Only what the user changed; everything else follows the saved defaults. */
  const [draft, setDraft] = useState<Partial<MetaDefaults>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);

  // A default whose account is no longer selected or usable is not offered, so it reads as "None".
  const offered = (id: string | null, kind: ConnectedAsset['kind']) =>
    selectable.some((asset) => asset.id === id && asset.kind === kind) ? id : null;
  const chosen: MetaDefaults = {
    adAccountId: offered(
      draft.adAccountId === undefined ? saved.adAccountId : draft.adAccountId,
      'ad_account',
    ),
    pageId: offered(draft.pageId === undefined ? saved.pageId : draft.pageId, 'page'),
  };
  const dirty = chosen.adAccountId !== saved.adAccountId || chosen.pageId !== saved.pageId;
  const editable = canEdit && connectionUsable && !saving;
  const fieldErrors = FIELDS.map((field) => issueTextAt(error, field.key));
  const generalError =
    error !== null && fieldErrors.every((text) => text === undefined) ? describeError(error) : null;

  const save = async () => {
    setSaving(true);
    setError(null);
    setDone(false);
    try {
      await onSave(chosen);
      setDraft({});
      setDone(true);
    } catch (caught) {
      setError(caught);
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        {FIELDS.map((field, index) => (
          <Select
            key={field.key}
            label={field.label}
            value={chosen[field.key] ?? ''}
            disabled={!editable}
            error={fieldErrors[index]}
            hint={
              saved[field.key] !== null && offered(saved[field.key], field.kind) === null
                ? 'The saved default can no longer be used. Choose another.'
                : undefined
            }
            onChange={(event) => {
              const value = event.target.value;
              setDone(false);
              setError(null);
              setDraft((current) => ({ ...current, [field.key]: value === '' ? null : value }));
            }}
          >
            <option value="">None</option>
            {selectable
              .filter((asset) => asset.kind === field.kind)
              .map((asset) => (
                <option key={asset.id} value={asset.id}>
                  {asset.name}
                </option>
              ))}
          </Select>
        ))}
      </div>
      {generalError !== null && (
        <p role="alert" className="text-body text-danger-fg">
          Not saved. {generalError}
        </p>
      )}
      {done && !dirty && (
        <p role="status" className="text-body text-success">
          Defaults saved.
        </p>
      )}
      {!canEdit ? (
        <p className="text-body text-fg-muted">Only an Owner or Admin can change these.</p>
      ) : !connectionUsable ? (
        <p className="text-body text-fg-muted">Reconnect Facebook to change these.</p>
      ) : (
        <div>
          <Button
            variant="secondary"
            disabled={saving || !dirty}
            onClick={() => {
              void save();
            }}
          >
            {saving ? 'Saving…' : 'Save defaults'}
          </Button>
        </div>
      )}
    </>
  );
}
