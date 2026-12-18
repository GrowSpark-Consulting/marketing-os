import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BrainItemList, type BrainItemListProps } from './brain-item-list';
import type { BrainItem } from './brain-model';

const services: BrainItem[] = [
  {
    id: 's1',
    status: 'accepted',
    title: 'Meta ads management',
    description: 'Lead campaigns',
    price: { amountMinor: 1500000, currency: 'INR' },
  },
  { id: 's2', status: 'draft', title: 'SEO audit', description: null, price: null },
];

function renderList(props: Partial<BrainItemListProps> = {}) {
  const handlers = {
    onSave: vi.fn(),
    onDelete: vi.fn(),
    onDecideDraft: vi.fn(),
  };
  render(
    <BrainItemList
      kind="service"
      items={services}
      canEdit
      currency="INR"
      locale="en-IN"
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('BrainItemList', () => {
  it('lists items with money in the business currency and marks AI drafts', () => {
    renderList();
    const accepted = screen.getByRole('listitem', { name: 'Meta ads management' });
    expect(within(accepted).getByText('₹15,000.00')).toBeTruthy();
    expect(within(accepted).queryByText('AI draft')).toBeNull();

    const draft = screen.getByRole('listitem', { name: 'SEO audit' });
    expect(within(draft).getByText('AI draft')).toBeTruthy();
    expect(within(draft).getByText('Price on request')).toBeTruthy();
  });

  it('accepts or rejects a drafted item', async () => {
    const user = userEvent.setup();
    const { onDecideDraft } = renderList();
    const draft = screen.getByRole('listitem', { name: 'SEO audit' });

    await user.click(within(draft).getByRole('button', { name: 'Accept' }));
    expect(onDecideDraft).toHaveBeenLastCalledWith('s2', 'accept');
    await user.click(within(draft).getByRole('button', { name: 'Reject' }));
    expect(onDecideDraft).toHaveBeenLastCalledWith('s2', 'reject');
  });

  it('adds a service with a price in minor units', async () => {
    const user = userEvent.setup();
    const { onSave } = renderList();

    await user.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = screen.getByRole('dialog', { name: 'Add service' });
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Website design');
    await user.type(within(dialog).getByRole('textbox', { name: /Price/ }), '25,000.50');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledWith(null, {
      title: 'Website design',
      description: null,
      price: { amountMinor: 2500050, currency: 'INR' },
      priceNote: null,
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows validation errors and does not save', async () => {
    const user = userEvent.setup();
    const { onSave } = renderList();

    await user.click(screen.getByRole('button', { name: 'Add service' }));
    const dialog = screen.getByRole('dialog', { name: 'Add service' });
    await user.type(within(dialog).getByRole('textbox', { name: /Price/ }), '12.345');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(within(dialog).getByText('Enter a name.')).toBeTruthy();
    expect(within(dialog).getByText('Use at most 2 decimal places.')).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('edits an existing item with its values filled in', async () => {
    const user = userEvent.setup();
    const { onSave } = renderList();

    await user.click(screen.getByRole('button', { name: 'Edit Meta ads management' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit service' });
    const price = within(dialog).getByRole('textbox', { name: /Price/ });
    expect((price as HTMLInputElement).value).toBe('15000.00');
    await user.clear(price);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledWith('s1', {
      title: 'Meta ads management',
      description: 'Lead campaigns',
      price: null,
      priceNote: null,
    });
  });

  it('asks before deleting', async () => {
    const user = userEvent.setup();
    const { onDelete } = renderList();

    await user.click(screen.getByRole('button', { name: 'Delete Meta ads management' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete this service?' });
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Delete' }));
    expect(onDelete).toHaveBeenCalledWith('s1');
  });

  it('validates offer dates', async () => {
    const user = userEvent.setup();
    const { onSave } = renderList({ kind: 'offer', items: [] });

    await user.click(screen.getByRole('button', { name: 'Add offer' }));
    const dialog = screen.getByRole('dialog', { name: 'Add offer' });
    await user.type(within(dialog).getByRole('textbox', { name: /Name/ }), 'Diwali 20% off');
    await user.type(within(dialog).getByLabelText('Starts on'), '2026-11-10');
    await user.type(within(dialog).getByLabelText('Ends on'), '2026-11-01');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      within(dialog).getByText('The end date must be on or after the start date.'),
    ).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('shows an empty state, and nothing to change for a member without edit rights', () => {
    renderList({ kind: 'audience', items: [], canEdit: false });
    expect(screen.getByText('No audiences yet')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows drafted items read-only to a member without edit rights', () => {
    renderList({ canEdit: false });
    const draft = screen.getByRole('listitem', { name: 'SEO audit' });
    expect(within(draft).getByText('AI draft')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
