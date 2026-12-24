import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { MetaAssetPicker, type MetaAssetPickerProps } from './meta-asset-picker';
import type { MetaAsset, MetaAssetKindOption } from './meta-model';

// Test fixtures only; the real list comes from the API.
const KINDS: MetaAssetKindOption[] = [
  { kind: 'ad_account', label: 'Ad accounts', singular: 'Ad account', multiple: false },
  { kind: 'page', label: 'Facebook Pages', singular: 'Facebook Page', multiple: true },
  {
    kind: 'instagram_account',
    label: 'Instagram accounts',
    singular: 'Instagram account',
    multiple: true,
  },
];

const asset = (
  id: string,
  kind: MetaAsset['kind'],
  name: string,
  unavailableReason: string | null = null,
): MetaAsset => ({ id, kind, name, detail: null, unavailableReason });

const ASSETS: MetaAsset[] = [
  asset('act_1', 'ad_account', 'Main ads'),
  asset('act_2', 'ad_account', 'Old ads', 'This ad account is disabled.'),
  asset('p1', 'page', 'Smile Clinic'),
  asset('p2', 'page', 'Smile Clinic Kids'),
];

function renderPicker(props: Partial<MetaAssetPickerProps> = {}) {
  const onSave = vi.fn<(ids: readonly string[]) => Promise<void>>(() => Promise.resolve());
  const view = render(
    <MetaAssetPicker
      state={{ status: 'ready', assets: ASSETS }}
      kinds={KINDS}
      saved={[]}
      canEdit
      onSave={onSave}
      locale="en-IN"
      {...props}
    />,
  );
  return { onSave, ...view };
}

const box = (name: RegExp) => screen.getByRole<HTMLInputElement>('checkbox', { name });
const summary = () => screen.getByText('Selected:').closest('p')?.textContent;
const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name });

describe('MetaAssetPicker', () => {
  it('shows loading, a load error with retry, and a refusal', async () => {
    const user = userEvent.setup();
    const { rerender } = renderPicker({ state: { status: 'loading' } });
    expect(screen.getByText('Loading your Facebook accounts…')).toBeTruthy();

    const onRetry = vi.fn();
    const base = { kinds: KINDS, saved: [], canEdit: true, onSave: vi.fn(), locale: 'en-IN' };
    rerender(
      <MetaAssetPicker
        {...base}
        state={{ status: 'error', message: 'Could not load.', onRetry }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();

    rerender(
      <MetaAssetPicker
        {...base}
        state={{
          status: 'denied',
          message: 'Facebook did not allow Marketing OS to see your Pages.',
        }}
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('did not allow');
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('says when Facebook shared nothing, and offers a reconnect', async () => {
    const user = userEvent.setup();
    const onReconnect = vi.fn();
    renderPicker({ state: { status: 'ready', assets: [] }, onReconnect });
    expect(screen.getByText('Facebook shared nothing to use yet')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(onReconnect).toHaveBeenCalledOnce();
  });

  it('does not assume every kind exists', () => {
    renderPicker();
    expect(
      screen.getByText('Facebook did not share any instagram accounts with Marketing OS.'),
    ).toBeTruthy();
  });

  it('searches by name or ID and filters by kind', async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'kids');
    expect(screen.queryByRole('checkbox', { name: /^Smile Clinic$/ })).toBeNull();
    expect(box(/^Smile Clinic Kids$/)).toBeTruthy();
    expect(screen.getAllByText('No matches.')).toHaveLength(1);

    await user.clear(screen.getByRole('searchbox', { name: 'Search' }));
    await user.click(screen.getByRole('button', { name: 'Ad accounts' }));
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(radio(/Main ads/)).toBeTruthy();
  });

  it('selects and deselects, one ad account at a time, never an unavailable one', async () => {
    const user = userEvent.setup();
    renderPicker();
    await user.click(box(/^Smile Clinic Kids$/));
    await user.click(box(/^Smile Clinic$/));
    await user.click(radio(/Main ads/));
    expect(summary()).toContain('1 Ad account, 2 Facebook Pages');

    expect(radio(/Old ads/).disabled).toBe(true);
    expect(screen.getByText('This ad account is disabled.')).toBeTruthy();

    await user.click(box(/^Smile Clinic Kids$/));
    await user.click(radio(/^No ad account$/));
    expect(summary()).toContain('1 Facebook Page');
    expect(radio(/Main ads/).checked).toBe(false);
    expect(radio(/^No ad account$/).checked).toBe(true);
  });

  it('confirms the change before saving and sends the chosen IDs', async () => {
    const user = userEvent.setup();
    const { onSave } = renderPicker({ saved: ['p1'] });
    expect(box(/^Smile Clinic$/).checked).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Review and save' }).disabled,
    ).toBe(true);

    await user.click(radio(/Main ads/));
    await user.click(box(/^Smile Clinic$/));
    expect(screen.getByText('(not saved)')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Review and save' }));

    const dialog = screen.getByRole('dialog');
    expect(
      within(within(dialog).getByRole('region', { name: 'Start using' })).getByText('Main ads'),
    ).toBeTruthy();
    expect(
      within(within(dialog).getByRole('region', { name: 'Stop using' })).getByText('Smile Clinic'),
    ).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();

    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onSave).toHaveBeenCalledWith(['act_1']);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says "Saved." once the parent passes the new saved list, and clears it on the next edit', async () => {
    const user = userEvent.setup();
    function Parent() {
      const [saved, setSaved] = useState<readonly string[]>([]);
      return (
        <MetaAssetPicker
          state={{ status: 'ready', assets: ASSETS }}
          kinds={KINDS}
          saved={saved}
          canEdit
          onSave={(ids) => {
            setSaved([...ids].reverse());
            return Promise.resolve();
          }}
          locale="en-IN"
        />
      );
    }
    render(<Parent />);
    await user.click(box(/^Smile Clinic$/));
    await user.click(box(/^Smile Clinic Kids$/));
    await user.click(screen.getByRole('button', { name: 'Review and save' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('status')).textContent).toContain('Saved.');
    expect(box(/^Smile Clinic Kids$/).checked).toBe(true);

    await user.click(box(/^Smile Clinic$/));
    expect(screen.queryByText('Saved.')).toBeNull();
  });

  it('keeps the choice after a failed save and retries', async () => {
    const user = userEvent.setup();
    const onSave = vi
      .fn<(ids: readonly string[]) => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiRequestError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'x',
          requestId: 'r',
        }),
      )
      .mockResolvedValueOnce(undefined);
    renderPicker({ onSave });
    await user.click(box(/^Smile Clinic Kids$/));
    await user.click(screen.getByRole('button', { name: 'Review and save' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));

    const dialog = screen.getByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toContain('Not saved.');
    expect(box(/^Smile Clinic Kids$/).checked).toBe(true);
    await user.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(onSave).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('undoes unsaved changes', async () => {
    const user = userEvent.setup();
    renderPicker({ saved: ['p1'] });
    await user.click(box(/^Smile Clinic$/));
    await user.click(screen.getByRole('button', { name: 'Undo changes' }));
    expect(box(/^Smile Clinic$/).checked).toBe(true);
  });

  it('is read-only below Owner, showing only what is saved', () => {
    renderPicker({ canEdit: false, saved: ['p2'] });
    expect(screen.getByText('Only an Owner can change these.')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Review and save' })).toBeNull();
    expect(
      within(screen.getByRole('list', { name: 'In use' })).getByText('Smile Clinic Kids'),
    ).toBeTruthy();
  });
});

describe('MetaAssetPicker: warnings', () => {
  it('shows a warning under an asset that can still be chosen', () => {
    renderPicker({
      state: {
        status: 'ready',
        assets: [
          {
            ...asset('act_9', 'ad_account', 'No card ads'),
            warning: 'No payment method on Facebook. Add one before publishing ads.',
          },
        ],
      },
    });
    expect(screen.getByText(/No payment method on Facebook/)).toBeTruthy();
    expect(radio(/No card ads/).disabled).toBe(false);
  });
});

describe('MetaAssetPicker: IDs and limits', () => {
  it('shows Meta’s ID, not ours', () => {
    renderPicker({
      state: {
        status: 'ready',
        assets: [{ ...asset('our-id', 'page', 'Smile Clinic'), externalId: '2001001001' }],
      },
    });
    expect(screen.getByText('2001001001')).toBeTruthy();
    expect(screen.queryByText('our-id')).toBeNull();
  });

  it('turns the other boxes off at the limit, and on again after unticking one', async () => {
    const user = userEvent.setup();
    renderPicker({
      kinds: [
        { kind: 'page', label: 'Facebook Pages', singular: 'Page', multiple: true, maxSelected: 1 },
      ],
    });
    expect(screen.getByText('Choose up to 1')).toBeTruthy();
    await user.click(box(/^Smile Clinic$/));
    expect(box(/^Smile Clinic Kids$/).disabled).toBe(true);
    expect(screen.getByText('Untick one to choose another.')).toBeTruthy();
    await user.click(box(/^Smile Clinic$/));
    expect(box(/^Smile Clinic Kids$/).disabled).toBe(false);
  });
});
