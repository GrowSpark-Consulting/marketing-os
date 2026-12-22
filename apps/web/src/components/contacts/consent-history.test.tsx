import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import {
  ConsentHistory,
  type ConsentHistoryEntry,
  type ConsentHistoryPage,
} from './consent-history';
import { BUSINESS } from './test-fixtures';

const GRANTED: ConsentHistoryEntry = {
  id: 'r1',
  channel: 'whatsapp',
  status: 'granted',
  source: 'ad_lead',
  wording: 'Yes, send me updates on WhatsApp',
  recordedAt: '2026-12-10T05:30:00Z',
  ipAddress: '203.0.113.7',
  recordedByLabel: 'System',
};

const WITHDRAWN: ConsentHistoryEntry = {
  id: 'r2',
  channel: 'whatsapp',
  status: 'withdrawn',
  source: 'manual',
  wording: 'Asked us to stop on a call',
  recordedAt: '2026-12-15T09:00:00Z',
  ipAddress: null,
  recordedByLabel: 'Priya Sharma',
};

function page(
  entries: ConsentHistoryEntry[],
  nextCursor: string | null = null,
): ConsentHistoryPage {
  return { entries, nextCursor };
}

describe('ConsentHistory', () => {
  it('loads nothing until asked, then lists every record with who recorded it', async () => {
    const user = userEvent.setup();
    const onLoad = vi.fn().mockResolvedValue(page([WITHDRAWN, GRANTED]));
    render(<ConsentHistory business={BUSINESS} onLoad={onLoad} />);
    expect(onLoad).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    expect(onLoad).toHaveBeenCalledWith(null);
    expect(await screen.findByText('Withdrawn')).toBeTruthy();
    expect(screen.getByText('Given')).toBeTruthy();
    expect(screen.getByText(/Priya Sharma/)).toBeTruthy();
    expect(screen.getByText('“Asked us to stop on a call”')).toBeTruthy();
    expect(screen.getByText('IP address 203.0.113.7')).toBeTruthy();
  });

  it('says so when nothing was ever recorded', async () => {
    const user = userEvent.setup();
    render(<ConsentHistory business={BUSINESS} onLoad={vi.fn().mockResolvedValue(page([]))} />);
    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    expect(await screen.findByText('No consent has been recorded for this contact.')).toBeTruthy();
  });

  it('loads the next page with the cursor', async () => {
    const user = userEvent.setup();
    const onLoad = vi
      .fn()
      .mockResolvedValueOnce(page([WITHDRAWN], 'cursor-2'))
      .mockResolvedValueOnce(page([GRANTED]));
    render(<ConsentHistory business={BUSINESS} onLoad={onLoad} />);
    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(onLoad).toHaveBeenLastCalledWith('cursor-2');
    expect(await screen.findByText('Given')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('shows a failure with Try again', async () => {
    const user = userEvent.setup();
    const onLoad = vi
      .fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(page([GRANTED]));
    render(<ConsentHistory business={BUSINESS} onLoad={onLoad} />);
    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not load the consent history.',
    );
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Given')).toBeTruthy();
  });

  it('reloads an open history when reloadKey changes, and not a closed one', async () => {
    const user = userEvent.setup();
    const onLoad = vi.fn().mockResolvedValue(page([GRANTED]));
    const { rerender } = render(
      <ConsentHistory business={BUSINESS} onLoad={onLoad} reloadKey={0} />,
    );
    rerender(<ConsentHistory business={BUSINESS} onLoad={onLoad} reloadKey={1} />);
    expect(onLoad).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    await screen.findByText('Given');
    rerender(<ConsentHistory business={BUSINESS} onLoad={onLoad} reloadKey={2} />);
    await waitFor(() => {
      expect(onLoad).toHaveBeenCalledTimes(2);
    });
  });

  it('hides again', async () => {
    const user = userEvent.setup();
    render(
      <ConsentHistory business={BUSINESS} onLoad={vi.fn().mockResolvedValue(page([GRANTED]))} />,
    );
    await user.click(screen.getByRole('button', { name: 'Show consent history' }));
    await user.click(await screen.findByRole('button', { name: 'Hide consent history' }));
    expect(screen.queryByText('Given')).toBeNull();
    expect(screen.getByRole('button', { name: 'Show consent history' })).toBeTruthy();
  });
});
