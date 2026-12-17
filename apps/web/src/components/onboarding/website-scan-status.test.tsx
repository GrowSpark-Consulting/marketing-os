import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { displaySite, WebsiteScanStatus } from './website-scan-status';

describe('WebsiteScanStatus', () => {
  it.each(['queued', 'running', 'retrying'] as const)(
    'shows "Reading your website…" while %s, with no percentage',
    (state) => {
      render(<WebsiteScanStatus site="https://www.smiledental.in/" state={state} />);
      const status = screen.getByRole('status');
      expect(status.textContent).toContain('Reading your website…');
      expect(status.textContent).toContain('smiledental.in');
      expect(status.getAttribute('aria-busy')).toBe('true');
      expect(screen.queryByRole('progressbar')).toBeNull();
      expect(status.textContent).not.toMatch(/%|minute|second/);
    },
  );

  it('says when it is waiting or retrying', () => {
    const { rerender } = render(<WebsiteScanStatus site="https://a.in/" state="queued" />);
    expect(screen.getByRole('status').textContent).toContain('Waiting to start');
    rerender(<WebsiteScanStatus site="https://a.in/" state="retrying" />);
    expect(screen.getByRole('status').textContent).toContain('trying again');
  });

  it('says when it is done', () => {
    render(<WebsiteScanStatus site="https://a.in/" state="completed" />);
    expect(screen.getByRole('status').textContent).toContain('Finished reading a.in');
  });

  it('explains a failure in plain words and offers Try again only when allowed', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<WebsiteScanStatus site="https://a.in/" state="failed" />);
    expect(screen.getByRole('alert').textContent).toContain('We could not read a.in');
    expect(screen.getByRole('alert').textContent).toContain('carry on with the questions');
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();

    rerender(<WebsiteScanStatus site="https://a.in/" state="failed" onRetry={onRetry} />);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('displaySite', () => {
  it('shows the host name without www', () => {
    expect(displaySite('https://www.smiledental.in/about')).toBe('smiledental.in');
    expect(displaySite('not a url')).toBe('not a url');
  });
});
