import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AllowanceBanner, type AllowanceBannerProps } from './allowance-banner';
import { warningDismissalKey } from './allowance-dismissal';

// Test fixtures only: made-up IDs and numbers.
const BUSINESS_A = '01938f2a-7c4e-7a10-9b3d-2f1e0c5d6a7b';
const BUSINESS_B = '01938f2a-0000-7000-8000-000000000000';
const DECEMBER = '2026-11-30T18:30:00.000Z';
const JANUARY = '2026-12-31T18:30:00.000Z';

const base: AllowanceBannerProps = {
  level: 'warning',
  percentUsed: 82.4,
  businessId: BUSINESS_A,
  periodStart: DECEMBER,
  locale: 'en-IN',
};

const banner = () => screen.queryByRole('status', { name: 'AI allowance' });
const dismissButton = () =>
  screen.queryByRole('button', { name: 'Dismiss the AI allowance warning' });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('AllowanceBanner', () => {
  it('shows nothing at the ok level, whatever the percentage', () => {
    render(<AllowanceBanner {...base} level="ok" percentUsed={99} />);
    expect(banner()).toBeNull();
  });

  it('shows nothing for a missing or unknown level', () => {
    const { rerender } = render(<AllowanceBanner {...base} level={null} />);
    expect(banner()).toBeNull();
    rerender(
      <AllowanceBanner {...base} level={'paused' as unknown as AllowanceBannerProps['level']} />,
    );
    expect(banner()).toBeNull();
  });

  it('shows the warning with the server percentage at the warning level', () => {
    render(<AllowanceBanner {...base} />);
    expect(banner()?.textContent).toContain('You have used 82% of your monthly AI allowance');
    expect(banner()?.textContent).toContain('may be blocked');
    expect(dismissButton()).toBeTruthy();
  });

  it('follows the level, not the percentage', () => {
    // 95% but the server says ok: no banner. 50% but the server says warning: the warning.
    const { rerender } = render(<AllowanceBanner {...base} level="ok" percentUsed={95} />);
    expect(banner()).toBeNull();
    rerender(<AllowanceBanner {...base} level="warning" percentUsed={50} />);
    expect(banner()?.textContent).toContain('50%');
  });

  it('rounds only the display: 99.9% at the warning level is still the warning', () => {
    render(<AllowanceBanner {...base} percentUsed={99.9} />);
    expect(banner()?.textContent).toContain('99%');
    expect(dismissButton()).toBeTruthy();
  });

  it('shows the reached banner, without a dismiss button, at the reached level', () => {
    render(<AllowanceBanner {...base} level="reached" percentUsed={100} />);
    const text = banner()?.textContent ?? '';
    expect(text).toContain('Your monthly AI allowance is used up (100% used)');
    expect(text).toContain('Heavy AI tasks');
    expect(text).toContain('applies to heavy tasks only.');
    expect(dismissButton()).toBeNull();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('shows the true percentage above 100%', () => {
    render(<AllowanceBanner {...base} level="reached" percentUsed={134.2} />);
    expect(banner()?.textContent).toContain('(134% used)');
  });

  it('keeps the reached banner even when the warning was dismissed for the period', async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AllowanceBanner {...base} />);
    await user.click(dismissButton() as HTMLElement);
    rerender(<AllowanceBanner {...base} level="reached" percentUsed={100} />);
    expect(banner()?.textContent).toContain('used up');
  });

  it('never shows two banners', () => {
    render(<AllowanceBanner {...base} level="reached" />);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it.each([
    ['missing', null],
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('leaves out a %s percentage instead of showing a wrong one', (_name, percentUsed) => {
    const { unmount } = render(<AllowanceBanner {...base} percentUsed={percentUsed} />);
    expect(banner()?.textContent).toContain('You are close to your monthly AI allowance');
    expect(banner()?.textContent).not.toMatch(/NaN|Infinity|%/);
    unmount();
    render(<AllowanceBanner {...base} level="reached" percentUsed={percentUsed} />);
    expect(banner()?.textContent).toContain('Your monthly AI allowance is used up');
    expect(banner()?.textContent).not.toMatch(/NaN|Infinity|%/);
  });

  describe('dismissing the warning', () => {
    it('hides it and remembers it for the same business and period', async () => {
      const user = userEvent.setup();
      const { unmount } = render(<AllowanceBanner {...base} />);
      await user.click(dismissButton() as HTMLElement);
      expect(banner()).toBeNull();
      expect(localStorage.getItem(warningDismissalKey(BUSINESS_A, DECEMBER) as string)).toBe('1');

      // A later visit (new mount), even at a higher percentage in the same period: still hidden.
      unmount();
      render(<AllowanceBanner {...base} percentUsed={88} />);
      expect(banner()).toBeNull();
    });

    it('shows it again for another business', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<AllowanceBanner {...base} />);
      await user.click(dismissButton() as HTMLElement);
      rerender(<AllowanceBanner {...base} businessId={BUSINESS_B} />);
      expect(banner()).toBeTruthy();
    });

    it('shows it again for another billing period', async () => {
      const user = userEvent.setup();
      const { rerender } = render(<AllowanceBanner {...base} />);
      await user.click(dismissButton() as HTMLElement);
      rerender(<AllowanceBanner {...base} periodStart={JANUARY} />);
      expect(banner()).toBeTruthy();
    });

    it.each([
      ['no business ID', { businessId: null }],
      ['no period start', { periodStart: null }],
      ['an invalid period start', { periodStart: 'not a date' }],
    ])('with %s: hides it on this screen only and stores nothing', async (_name, missing) => {
      const user = userEvent.setup();
      const props = { ...base, ...missing };
      const { unmount } = render(<AllowanceBanner {...props} />);
      await user.click(dismissButton() as HTMLElement);
      expect(banner()).toBeNull();
      expect(localStorage.length).toBe(0);

      // Not remembered: a new mount shows it, and so does any other business.
      unmount();
      render(<AllowanceBanner {...props} />);
      expect(banner()).toBeTruthy();
    });

    it('still hides it on this screen when storage fails, and shows it on the next visit', async () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new DOMException('Quota exceeded', 'QuotaExceededError');
      });
      const user = userEvent.setup();
      const { unmount } = render(<AllowanceBanner {...base} />);
      await user.click(dismissButton() as HTMLElement);
      expect(banner()).toBeNull();
      unmount();
      render(<AllowanceBanner {...base} />);
      expect(banner()).toBeTruthy();
    });

    it('shows the warning when storage cannot be read', () => {
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new DOMException('Denied', 'SecurityError');
      });
      render(<AllowanceBanner {...base} />);
      expect(banner()).toBeTruthy();
    });

    it('follows a dismissal made in another tab', () => {
      render(<AllowanceBanner {...base} />);
      expect(banner()).toBeTruthy();
      const key = warningDismissalKey(BUSINESS_A, DECEMBER) as string;
      act(() => {
        localStorage.setItem(key, '1');
        window.dispatchEvent(new StorageEvent('storage', { key }));
      });
      expect(banner()).toBeNull();
    });

    it('works from the keyboard', async () => {
      const user = userEvent.setup();
      render(<AllowanceBanner {...base} />);
      await user.tab();
      expect(document.activeElement).toBe(dismissButton());
      await user.keyboard('{Enter}');
      expect(banner()).toBeNull();
    });
  });

  it('wraps on narrow screens instead of overflowing', () => {
    render(<AllowanceBanner {...base} />);
    const root = banner() as HTMLElement;
    expect(root.className).toContain('min-w-0');
    expect(root.querySelector('.flex-1')?.className).toContain('min-w-0');
  });
});
