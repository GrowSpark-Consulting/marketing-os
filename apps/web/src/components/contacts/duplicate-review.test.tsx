import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DuplicateReview, type DuplicateReviewProps } from './duplicate-review';
import { BUSINESS, PRIYA, RAVI } from './test-fixtures';

const FLAG = {
  id: 'd1',
  matchedOn: ['phone', 'email'] as const,
  contacts: [PRIYA, { ...RAVI, name: 'Priya S' }] as const,
  flaggedAt: '2026-12-15T05:30:00Z',
};

function renderReview(props: Partial<DuplicateReviewProps> = {}) {
  const onNotDuplicate = vi.fn();
  render(
    <DuplicateReview
      state={{ status: 'success', flags: [FLAG] }}
      business={BUSINESS}
      hrefFor={(id) => `/b/biz/contacts/${id}`}
      backHref="/b/biz/contacts"
      canDecide
      onNotDuplicate={onNotDuplicate}
      {...props}
    />,
  );
  return { onNotDuplicate };
}

describe('DuplicateReview', () => {
  it('shows both contacts side by side with what matched', () => {
    renderReview();
    const pair = screen.getByRole('listitem', { name: 'Priya Sharma and Priya S' });
    expect(within(pair).getByText('Same phone number and email')).toBeTruthy();
    expect(within(pair).getByRole('link', { name: 'Priya S' }).getAttribute('href')).toBe(
      '/b/biz/contacts/c2',
    );
    expect(within(pair).queryByRole('button', { name: /merge/i })).toBeNull();
  });

  it('marks a pair as not a duplicate once, even on a double click', async () => {
    const user = userEvent.setup();
    let finish: () => void = () => undefined;
    const onNotDuplicate = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderReview({ onNotDuplicate });
    await user.dblClick(screen.getByRole('button', { name: 'Not a duplicate' }));
    expect(onNotDuplicate).toHaveBeenCalledExactlyOnceWith('d1');
    finish();
  });

  it('shows a failed decision next to the pair', async () => {
    const user = userEvent.setup();
    renderReview({ onNotDuplicate: vi.fn().mockRejectedValue(new Error('Network down')) });
    await user.click(screen.getByRole('button', { name: 'Not a duplicate' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
  });

  it('is read-only for Viewers and has an empty state', () => {
    renderReview({ canDecide: false, state: { status: 'success', flags: [] } });
    expect(screen.getByText('No possible duplicates')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Not a duplicate' })).toBeNull();
  });
});
