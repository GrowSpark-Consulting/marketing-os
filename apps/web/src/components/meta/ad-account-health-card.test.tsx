import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AdAccountHealth } from './ad-account-checks';
import { AdAccountHealthCard } from './ad-account-health-card';

const BUSINESS = { locale: 'en-IN', timezone: 'Asia/Kolkata' };

const BLOCKED: Extract<AdAccountHealth, { status: 'checked' }> = {
  status: 'checked',
  accountName: 'Sunrise Dental Ads',
  accountExternalId: '1001001001',
  lastCheckedAt: '2026-12-21T06:00:00Z',
  canRunAds: false,
  reasons: ['No payment method on Facebook. Add one in Ads Manager before ads can be published.'],
  checks: [
    { id: 'status', label: 'Account status', tone: 'pass', detail: 'Active on Facebook.' },
    {
      id: 'payment',
      label: 'Payment method',
      tone: 'fail',
      detail: 'No payment method on Facebook. Add one in Ads Manager before ads can be published.',
    },
    { id: 'timezone', label: 'Time zone', tone: 'unknown', detail: 'Not shared.' },
  ],
};

describe('AdAccountHealthCard', () => {
  it('puts the reasons ads cannot run first, then every check with its result', () => {
    render(<AdAccountHealthCard business={BUSINESS} health={BLOCKED} />);
    expect(screen.getByText('Ads cannot run')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('Fix this before ads can run:');
    expect(screen.getByText(/Last checked with Facebook 21 Dec 2026/)).toBeTruthy();
    const checks = within(screen.getByRole('list', { name: 'Ad account checks' }));
    expect(checks.getByRole('listitem', { name: 'Account status' }).textContent).toContain('OK');
    expect(checks.getByRole('listitem', { name: 'Payment method' }).textContent).toContain(
      'Blocks ads',
    );
    expect(checks.getByRole('listitem', { name: 'Time zone' }).textContent).toContain('Unknown');
  });

  it('says it is ready when nothing blocks ads', () => {
    render(
      <AdAccountHealthCard
        business={BUSINESS}
        health={{ ...BLOCKED, canRunAds: true, reasons: [] }}
      />,
    );
    expect(screen.getByText('Ready for ads')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('asks for an ad account when none is chosen', () => {
    render(<AdAccountHealthCard business={BUSINESS} health={{ status: 'no_account' }} />);
    expect(screen.getByText(/Choose an ad account below/)).toBeTruthy();
  });
});
