import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { FoundItemsCard, type FoundItemGroup, type FoundItemsCardProps } from './found-items-card';

// Test fixtures only (UI types). The real shape comes from Dev A's contract (items 15–19).
const GROUPS: FoundItemGroup[] = [
  {
    id: 'about',
    title: 'About your business',
    items: [
      { id: 'i1', label: 'Business name', value: 'Smile Dental Clinic', confidence: 'high' },
      {
        id: 'i2',
        label: 'Description',
        value: 'Family dentistry.',
        confidence: 'high',
        multiline: true,
      },
    ],
  },
  {
    id: 'contact',
    title: 'Contact details',
    items: [{ id: 'i3', label: 'Phone', value: '+91 98400 00000', confidence: 'low' }],
  },
];

function controlledConfirm() {
  const calls: { resolve: () => void; reject: (error: Error) => void }[] = [];
  const onConfirm = vi.fn(
    () =>
      new Promise<void>((resolve, reject) => {
        calls.push({ resolve, reject });
      }),
  );
  const settle = async (index: number, outcome: 'resolve' | Error) => {
    await act(async () => {
      const call = calls[index];
      if (!call) throw new Error(`No confirm call ${String(index)}`);
      if (outcome === 'resolve') call.resolve();
      else call.reject(outcome);
      await Promise.resolve();
    });
  };
  return { onConfirm, settle };
}

function renderCard(props: Partial<FoundItemsCardProps> = {}) {
  const onConfirm = vi.fn(() => Promise.resolve());
  render(
    <FoundItemsCard
      title="Found in brochure.pdf"
      groups={GROUPS}
      canEdit
      onConfirm={onConfirm}
      {...props}
    />,
  );
  return { onConfirm };
}

const box = (label: string) =>
  screen.getByRole<HTMLInputElement>('checkbox', { name: `Include ${label}` });
const saveButton = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: /Save \d+ items? to Brain/ });

describe('FoundItemsCard', () => {
  it('groups the found items under their headings', () => {
    renderCard();
    const about = screen.getByRole('group', { name: 'About your business' });
    expect(within(about).getByRole('textbox', { name: 'Business name' })).toBeTruthy();
    expect(within(about).getByRole('textbox', { name: 'Description' })).toBeTruthy();
    const contact = screen.getByRole('group', { name: 'Contact details' });
    expect(within(contact).getByRole('textbox', { name: 'Phone' })).toBeTruthy();
    expect(screen.getByText('Nothing is saved to your Brain until you confirm.')).toBeTruthy();
  });

  it('marks unsure items "Please check" and leaves them unticked; sure items start ticked', () => {
    renderCard();
    const phone = screen.getByRole('listitem', { name: 'Phone' });
    expect(within(phone).getByText('Please check')).toBeTruthy();
    expect(box('Phone').checked).toBe(false);
    expect(box('Business name').checked).toBe(true);
    expect(
      within(screen.getByRole('listitem', { name: 'Business name' })).queryByText('Please check'),
    ).toBeNull();
    expect(saveButton().textContent).toBe('Save 2 items to Brain');
  });

  it('saves nothing until Confirm, then only the ticked items with their values', async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderCard();

    await user.click(box('Description'));
    await user.click(box('Phone'));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(saveButton().textContent).toBe('Save 2 items to Brain');

    await user.click(saveButton());
    expect(onConfirm).toHaveBeenCalledWith([
      { id: 'i1', value: 'Smile Dental Clinic', edited: false },
      { id: 'i3', value: '+91 98400 00000', edited: false },
    ]);
  });

  it('sends an edited value, and editing an item ticks it', async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderCard();

    const phone = screen.getByRole('textbox', { name: 'Phone' });
    await user.clear(phone);
    await user.type(phone, '+91 98400 12345');
    expect(box('Phone').checked).toBe(true);

    await user.click(saveButton());
    expect(onConfirm).toHaveBeenCalledWith([
      { id: 'i1', value: 'Smile Dental Clinic', edited: false },
      { id: 'i2', value: 'Family dentistry.', edited: false },
      { id: 'i3', value: '+91 98400 12345', edited: true },
    ]);
  });

  it('refuses a ticked item left empty', async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderCard();

    await user.clear(screen.getByRole('textbox', { name: 'Business name' }));
    await user.click(saveButton());
    expect(screen.getByText('Enter a value, or untick this item.')).toBeTruthy();
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('cannot save with nothing ticked', async () => {
    const user = userEvent.setup();
    renderCard();
    await user.click(box('Business name'));
    await user.click(box('Description'));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Save to Brain' }).disabled).toBe(
      true,
    );
  });

  it('confirms once: a double click sends one request, and the card locks after saving', async () => {
    const user = userEvent.setup();
    const { onConfirm, settle } = controlledConfirm();
    renderCard({ onConfirm });

    await user.dblClick(saveButton());
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Saving…' })).toBeTruthy();
    expect(box('Phone').disabled).toBe(true);

    await settle(0, 'resolve');
    expect(screen.getByText('Saved 2 items to your Brain.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(box('Phone').disabled).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Phone' }).disabled).toBe(true);
  });

  it('shows a failure, keeps the choices, and lets the user try again', async () => {
    const user = userEvent.setup();
    const { onConfirm, settle } = controlledConfirm();
    renderCard({ onConfirm });

    await user.click(saveButton());
    await settle(
      0,
      new ApiRequestError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'down',
        requestId: 'r1',
      }),
    );
    expect(screen.getByRole('alert').textContent).toBe(
      'Marketing OS is temporarily unavailable. Please try again shortly.',
    );
    expect(box('Business name').checked).toBe(true);
    expect(saveButton().disabled).toBe(false);

    await user.click(saveButton());
    expect(onConfirm).toHaveBeenCalledTimes(2);
    await settle(1, 'resolve');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is read-only for a member without edit rights', () => {
    renderCard({ canEdit: false });
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
    expect(box('Business name').disabled).toBe(true);
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Business name' }).disabled).toBe(
      true,
    );
    expect(screen.getByText(/Ask an Owner, Admin or Editor/)).toBeTruthy();
  });

  it('shows the accepted value beside a found one and leaves it unticked', async () => {
    const user = userEvent.setup();
    const { onConfirm } = renderCard({
      groups: [
        {
          id: 'about',
          title: 'About your business',
          items: [
            {
              id: 'i1',
              label: 'Business name',
              value: 'Smile Dental Clinic',
              confidence: 'high',
              accepted: 'Smile Dental',
            },
            { id: 'i2', label: 'Tagline', value: 'Smiles for all', confidence: 'high' },
          ],
        },
      ],
    });
    expect(screen.getByText('Already in your Brain')).toBeTruthy();
    expect(screen.getByText('In your Brain now:').textContent).toContain('Smile Dental');
    expect(box('Business name').checked).toBe(false);
    expect(box('Tagline').checked).toBe(true);

    await user.click(saveButton());
    expect(onConfirm).toHaveBeenCalledWith([{ id: 'i2', value: 'Smiles for all', edited: false }]);
  });

  it('says when nothing was found', () => {
    renderCard({ groups: [] });
    expect(screen.getByText('Nothing to add was found')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save/ })).toBeNull();
  });
});
