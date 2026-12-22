import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ContactList, type ContactListProps } from './contact-list';
import { EMPTY_FILTERS } from './contact-model';
import { BUSINESS, PRIYA, RAVI } from './test-fixtures';

function renderList(props: Partial<ContactListProps> = {}) {
  const handlers = { onFiltersChange: vi.fn(), onLoadMore: vi.fn(), onAddContact: vi.fn() };
  render(
    <ContactList
      state={{ status: 'success', contacts: [PRIYA, RAVI] }}
      filters={EMPTY_FILTERS}
      tagOptions={['vip', 'wholesale']}
      business={BUSINESS}
      hrefFor={(id) => `/b/biz/contacts/${id}`}
      {...handlers}
      {...props}
    />,
  );
  return handlers;
}

describe('ContactList', () => {
  it('lists contacts with status, customer value, source and a link to each page', () => {
    renderList();
    const priya = screen.getByRole('link', { name: 'Priya Sharma' });
    expect(priya.getAttribute('href')).toBe('/b/biz/contacts/c1');
    const row = priya.closest('tr');
    expect(row).not.toBeNull();
    const cells = within(row as HTMLElement);
    expect(cells.getByText('Customer')).toBeTruthy();
    expect(cells.getByText('₹25,000.00')).toBeTruthy();
    expect(cells.getByText('Meta lead ad')).toBeTruthy();
    expect(cells.getByText('vip')).toBeTruthy();
  });

  it('names a contact without a name by its phone and marks possible duplicates', () => {
    renderList();
    const ravi = screen.getByRole('link', { name: '+919812345678' });
    expect(within(ravi.closest('tr') as HTMLElement).getByText('Possible duplicate')).toBeTruthy();
  });

  it('searches only on submit, with trimmed text', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderList();
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), '  priya ');
    expect(onFiltersChange).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onFiltersChange).toHaveBeenCalledWith({ ...EMPTY_FILTERS, search: 'priya' });
  });

  it('applies filters and refuses a created range that ends before it starts', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderList();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Lead status' }), 'contacted');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Tag' }), 'vip');
    await user.type(screen.getByLabelText('Created from'), '2026-12-10');
    await user.type(screen.getByLabelText('Created to'), '2026-12-01');
    expect(screen.getByText('The end date must be on or after the start date.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Search' }).hasAttribute('disabled')).toBe(true);

    await user.clear(screen.getByLabelText('Created to'));
    await user.click(screen.getByRole('button', { name: 'Search' }));
    expect(onFiltersChange).toHaveBeenCalledWith({
      ...EMPTY_FILTERS,
      leadStatus: 'contacted',
      tag: 'vip',
      createdFrom: '2026-12-10',
    });
  });

  it('offers to clear filters when nothing matches', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderList({
      state: { status: 'success', contacts: [] },
      filters: { ...EMPTY_FILTERS, city: 'Goa' },
    });
    expect(screen.getByText('No contacts match')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Filters (1)' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear search and filters' }));
    expect(onFiltersChange).toHaveBeenCalledWith(EMPTY_FILTERS);
  });

  it('shows the empty list with Add contact, and hides Add contact without the callback', () => {
    renderList({ state: { status: 'success', contacts: [] } });
    expect(screen.getByText('No contacts yet')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Add contact' })).toHaveLength(2);
  });

  it('hides Add contact for members who cannot create contacts', () => {
    renderList({ onAddContact: undefined });
    expect(screen.queryByRole('button', { name: 'Add contact' })).toBeNull();
  });

  it('loads the next page', async () => {
    const user = userEvent.setup();
    const { onLoadMore } = renderList({ hasMore: true });
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalledOnce();
  });

  it('shows errors with Try again, and links to the duplicate review', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderList({
      state: { status: 'error', message: 'Something went wrong.' },
      onRetry,
      duplicateCount: 2,
      duplicatesHref: '/b/biz/contacts/duplicates',
    });
    expect(screen.getByText('2 possible duplicates are waiting for review.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledOnce();
  });
});

describe('ContactList: Leads preset', () => {
  it('switches to open leads and back to everyone at once', async () => {
    const user = userEvent.setup();
    const { onFiltersChange } = renderList();
    const group = screen.getByRole('group', { name: 'Show' });
    expect(
      within(group)
        .getByRole('button', { name: /Everyone/ })
        .getAttribute('aria-pressed'),
    ).toBe('true');
    await user.click(within(group).getByRole('button', { name: /Leads/ }));
    expect(onFiltersChange).toHaveBeenCalledWith({ ...EMPTY_FILTERS, leadStatus: 'open' });
  });

  it('marks Leads as chosen when the open-leads filter is applied', () => {
    renderList({ filters: { ...EMPTY_FILTERS, leadStatus: 'open' } });
    const group = screen.getByRole('group', { name: 'Show' });
    expect(within(group).getByRole('button', { name: /Leads/ }).getAttribute('aria-pressed')).toBe(
      'true',
    );
  });
});
