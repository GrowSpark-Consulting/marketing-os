import type { ConnectedAsset } from '@marketing-os/contracts';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { MetaDefaultsCard, type MetaDefaultsCardProps } from './meta-defaults-card';

const PAGE: Extract<ConnectedAsset, { kind: 'page' }> = {
  id: '01950000-0000-7000-8000-000000002001',
  externalId: '2001001001',
  name: 'Smile Clinic',
  selected: true,
  usable: true,
  problems: [],
  warnings: [],
  kind: 'page',
  instagramAccountExternalId: null,
};
const KIDS = { ...PAGE, id: '01950000-0000-7000-8000-000000002002', name: 'Smile Clinic Kids' };
const NONE = { adAccountId: null, pageId: null };

function renderCard(props: Partial<MetaDefaultsCardProps> = {}) {
  const onSave = vi.fn<MetaDefaultsCardProps['onSave']>(() => Promise.resolve());
  const base: MetaDefaultsCardProps = {
    state: { status: 'ready', defaults: { ...NONE, pageId: PAGE.id } },
    assets: [PAGE, KIDS],
    canEdit: true,
    connectionUsable: true,
    onSave,
    onRetry: vi.fn(),
  };
  render(<MetaDefaultsCard {...base} {...props} />);
  return { onSave };
}

const pageSelect = () =>
  screen.getByRole<HTMLSelectElement>('combobox', { name: 'Default Facebook Page' });
const saveButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Save defaults' });

const refusal = (code: string) =>
  new ApiRequestError({
    status: 400,
    code: 'VALIDATION_ERROR',
    message: 'The defaults are invalid.',
    details: { issues: [{ path: 'pageId', code, message: 'raw API text' }] },
    requestId: 'r1',
  });

describe('MetaDefaultsCard', () => {
  it('saves both defaults, keeping the one that was not changed', async () => {
    const user = userEvent.setup();
    const { onSave } = renderCard();
    expect(saveButton().disabled).toBe(true);
    await user.selectOptions(pageSelect(), KIDS.id);
    await user.click(saveButton());
    expect(onSave).toHaveBeenCalledWith({ adAccountId: null, pageId: KIDS.id });
  });

  it('offers nothing to save when the saved defaults could not be loaded', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderCard({ state: { status: 'error', message: 'Try later.' }, onRetry });
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it.each([
    ['unknown_asset', /no longer shared/],
    ['wrong_kind', /not the right kind/],
    ['not_selected', /must select it first/],
    ['asset_not_usable', /cannot be used right now/],
  ])('explains %s on the field it is about', async (code, text) => {
    const user = userEvent.setup();
    renderCard({ onSave: () => Promise.reject(refusal(code)) });
    await user.selectOptions(pageSelect(), KIDS.id);
    await user.click(saveButton());
    expect(await screen.findByText(text)).toBeDefined();
    expect(pageSelect().getAttribute('aria-invalid')).toBe('true');
    expect(screen.queryByText('Defaults saved.')).toBeNull();
  });

  it('explains a connection that stopped working', async () => {
    const user = userEvent.setup();
    renderCard({
      onSave: () =>
        Promise.reject(
          new ApiRequestError({
            status: 409,
            code: 'CONFLICT',
            message: 'x',
            details: { reason: 'connection_not_active' },
            requestId: 'r1',
          }),
        ),
    });
    await user.selectOptions(pageSelect(), KIDS.id);
    await user.click(saveButton());
    expect((await screen.findByRole('alert')).textContent).toContain('Facebook is not connected');
  });

  it('drops a saved default whose account can no longer be used', () => {
    renderCard({
      assets: [{ ...PAGE, usable: false, problems: ['insufficient_access'] }, KIDS],
    });
    expect(pageSelect().value).toBe('');
    expect(screen.getByText(/saved default can no longer be used/)).toBeDefined();
    expect(saveButton().disabled).toBe(false);
  });

  it('is read-only for an Editor or Viewer, and while Facebook needs a reconnect', () => {
    renderCard({ canEdit: false });
    expect(pageSelect().disabled).toBe(true);
    expect(screen.getByText('Only an Owner or Admin can change these.')).toBeDefined();
    expect(screen.queryByRole('button', { name: 'Save defaults' })).toBeNull();
  });

  it('is read-only while Facebook needs a reconnect', () => {
    renderCard({ connectionUsable: false });
    expect(pageSelect().disabled).toBe(true);
    expect(screen.getByText('Reconnect Facebook to change these.')).toBeDefined();
  });
});
