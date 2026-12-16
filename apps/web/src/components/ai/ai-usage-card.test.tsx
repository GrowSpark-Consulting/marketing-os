import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import { AiUsageCard } from './ai-usage-card';
import type { AiUsage } from './usage';

// Test fixtures only: made-up numbers in the display shape, not API data.
const usage: AiUsage = {
  // December 2026 in Asia/Kolkata.
  periodStart: '2026-11-30T18:30:00Z',
  periodEnd: '2026-12-31T18:29:59Z',
  creditsUsed: 8240,
  allowanceCredits: 10000,
  percentUsed: 82.4,
  creditsRemaining: 1760,
  level: 'warning',
  byFeature: [
    { feature: 'task.b', label: 'Feature B', credits: 2240 },
    { feature: 'task.a', label: 'Feature A', credits: 6000 },
  ],
  byDay: [
    { date: '2026-12-02', credits: 3000 },
    { date: '2026-12-01', credits: 1240 },
    { date: '2026-12-03', credits: 4000 },
  ],
};

function renderCard(state: DataState<AiUsage>, onRetry?: () => void) {
  return render(
    <AiUsageCard state={state} onRetry={onRetry} locale="en-IN" timezone="Asia/Kolkata" />,
  );
}

const success = (data: AiUsage): DataState<AiUsage> => ({ status: 'success', data });

function stat(label: string): string {
  const term = screen.getByText(label, { selector: 'dt' });
  return term.nextElementSibling?.textContent ?? '';
}

describe('AiUsageCard', () => {
  it('is a labelled region', () => {
    renderCard(success(usage));
    expect(screen.getByRole('region', { name: 'AI usage' })).toBeTruthy();
  });

  it('shows a loading skeleton announced once', () => {
    renderCard({ status: 'loading' });
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(within(status).getByText('Loading AI usage…')).toBeTruthy();
    expect(screen.queryByRole('meter')).toBeNull();
  });

  it('shows used, allowance, remaining, percent and the billing period', () => {
    renderCard(success(usage));
    expect(stat('Used')).toBe('8,240 credits');
    expect(stat('Monthly allowance')).toBe('10,000 credits');
    expect(stat('Remaining')).toBe('1,760 credits');
    expect(screen.getByText('82%')).toBeTruthy();
    expect(screen.getByText('Credits for 1–31 Dec 2026')).toBeTruthy();
  });

  it('shows the server level as text, not only colour', () => {
    renderCard(success(usage));
    expect(screen.getByText('Running low')).toBeTruthy();
  });

  it('ranks features by credits', () => {
    renderCard(success(usage));
    const list = screen.getByRole('region', { name: 'By feature' });
    const items = within(list).getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('Feature A');
    expect(items[0]?.textContent).toContain('6,000 credits');
    expect(items[1]?.textContent).toContain('Feature B');
  });

  it('summarises the daily chart and shows every day in the table view', async () => {
    const user = userEvent.setup();
    renderCard(success(usage));
    const byDay = screen.getByRole('region', { name: 'By day' });
    expect(within(byDay).getByRole('img').getAttribute('aria-label')).toBe(
      'Credits by day from 1 Dec 2026 to 3 Dec 2026. Highest: 4,000 credits on 3 Dec 2026.',
    );

    await user.click(within(byDay).getByRole('button', { name: 'Show as table' }));
    const rows = within(byDay).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      '1 Dec 20261,240',
      '2 Dec 20263,000',
      '3 Dec 20264,000',
    ]);

    await user.click(within(byDay).getByRole('button', { name: 'Show as chart' }));
    expect(within(byDay).getByRole('img')).toBeTruthy();
  });

  it('shows a day value on hover', () => {
    renderCard(success(usage));
    const chart = screen.getByRole('img');
    const columns = chart.children;
    const middle = columns[1];
    if (!middle) throw new Error('missing column');
    fireEvent.pointerEnter(middle);
    expect(screen.getByText(/credits · 2 Dec/).textContent).toBe('3,000 credits · 2 Dec');
    fireEvent.pointerLeave(chart);
    expect(screen.queryByText(/credits · 2 Dec/)).toBeNull();
  });

  it('drops a day tooltip when the data changes', () => {
    const { rerender } = renderCard(success(usage));
    const column = screen.getByRole('img').children[2];
    if (!column) throw new Error('missing column');
    fireEvent.pointerEnter(column);
    expect(screen.getByText(/credits · 3 Dec/)).toBeTruthy();
    rerender(
      <AiUsageCard
        state={success({ ...usage, byDay: [{ date: '2026-12-09', credits: 50 }] })}
        locale="en-IN"
        timezone="Asia/Kolkata"
      />,
    );
    expect(screen.queryByText(/credits · /)).toBeNull();
  });

  describe('allowance percentages', () => {
    it.each([
      { percentUsed: 0, level: 'ok' as const, text: '0%', badge: 'Within allowance', fill: '0' },
      { percentUsed: 50, level: 'ok' as const, text: '50%', badge: 'Within allowance', fill: '50' },
      { percentUsed: 80, level: 'warning' as const, text: '80%', badge: 'Running low', fill: '80' },
      {
        percentUsed: 100,
        level: 'reached' as const,
        text: '100%',
        badge: 'Allowance used up',
        fill: '100',
      },
    ])('$text with level $level', ({ percentUsed, level, text, badge, fill }) => {
      renderCard(success({ ...usage, percentUsed, level }));
      const meter = screen.getByRole('meter', { name: 'Allowance used' });
      expect(meter.getAttribute('aria-valuenow')).toBe(fill);
      expect(meter.getAttribute('aria-valuetext')).toBe(`${text} of the monthly allowance used`);
      expect(screen.getByText(badge)).toBeTruthy();
    });

    it('shows the true percentage above 100% and caps only the meter', () => {
      renderCard(
        success({
          ...usage,
          creditsUsed: 13420,
          percentUsed: 134.2,
          creditsRemaining: 0,
          level: 'reached',
        }),
      );
      expect(screen.getByText('134%')).toBeTruthy();
      expect(stat('Remaining')).toBe('0 credits');
      const meter = screen.getByRole('meter');
      expect(meter.getAttribute('aria-valuenow')).toBe('100');
      expect(meter.getAttribute('aria-valuetext')).toBe('134% of the monthly allowance used');
      expect((meter.firstElementChild as HTMLElement).style.width).toBe('100%');
    });

    it('takes the status from the server level, never from the percentage', () => {
      // 95% with the server saying "ok": the card must not decide it is a warning.
      renderCard(success({ ...usage, percentUsed: 95, level: 'ok' }));
      expect(screen.getByText('Within allowance')).toBeTruthy();
      expect(screen.queryByText('Running low')).toBeNull();
    });

    it('rounds the display down without changing the server level', () => {
      renderCard(success({ ...usage, percentUsed: 99.6, level: 'warning' }));
      expect(screen.getByText('99%')).toBeTruthy();
      expect(screen.getByText('Running low')).toBeTruthy();
    });
  });

  it('shows the empty state when nothing was used', () => {
    renderCard(
      success({
        ...usage,
        creditsUsed: 0,
        percentUsed: 0,
        creditsRemaining: 10000,
        level: 'ok',
        byFeature: [],
        byDay: [],
      }),
    );
    expect(screen.getByText('No AI usage yet this billing period')).toBeTruthy();
    expect(stat('Monthly allowance')).toBe('10,000 credits');
    expect(screen.queryByRole('region', { name: 'By feature' })).toBeNull();
  });

  it('shows the error with a retry', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    renderCard(
      {
        status: 'error',
        error: new ApiRequestError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Service unavailable.',
          requestId: null,
        }),
      },
      onRetry,
    );
    expect(screen.getByText('AI usage could not be loaded')).toBeTruthy();
    expect(
      screen.getByText('Marketing OS is temporarily unavailable. Please try again shortly.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('has no retry button when no retry is given', () => {
    renderCard({ status: 'error', error: new Error('boom') });
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('shows a dash for missing or invalid values instead of wrong numbers', () => {
    renderCard(
      success({
        ...usage,
        periodStart: null,
        periodEnd: 'not a date',
        allowanceCredits: null,
        percentUsed: Number.NaN,
        creditsRemaining: Number.POSITIVE_INFINITY,
        // An unknown level (for example a newer server): no status, neutral meter.
        level: 'paused' as unknown as AiUsage['level'],
        byFeature: [{ feature: 'task.a', label: 'Feature A', credits: null }],
        byDay: [
          { date: '2026-12-01', credits: 100 },
          { date: '2026-12-32', credits: 999 },
        ],
      }),
    );
    expect(stat('Monthly allowance')).toBe('—Not available');
    expect(stat('Remaining')).toBe('—Not available');
    expect(screen.getByText('Credits for this billing period')).toBeTruthy();
    expect(screen.getByRole('meter').getAttribute('aria-valuetext')).toBe('Not available');
    for (const label of ['Within allowance', 'Running low', 'Allowance used up']) {
      expect(screen.queryByText(label)).toBeNull();
    }
    const feature = screen.getByRole('region', { name: 'By feature' }).textContent;
    expect(feature).toContain('Not available');
    expect(feature).not.toContain('— credits');
    // The invalid day is left out, not guessed.
    expect(screen.getByRole('img').children).toHaveLength(1);
    expect(document.body.textContent).not.toMatch(/NaN|Infinity|Invalid Date|undefined/);
  });

  it('labels a feature without a server label "Unnamed feature" and shows its key', () => {
    renderCard(
      success({
        ...usage,
        byFeature: [
          { feature: 'content.new_task', label: '', credits: 900 },
          { feature: 'task.a', label: 'Feature A', credits: 100 },
        ],
      }),
    );
    const item = within(screen.getByRole('region', { name: 'By feature' })).getAllByRole(
      'listitem',
    )[0];
    expect(item?.textContent).toContain('Unnamed feature');
    expect(item?.textContent).toContain('content.new_task');
  });

  it('never mentions tokens, models or cost', () => {
    renderCard(success(usage));
    expect(document.body.textContent).not.toMatch(/token|model|cost|price|₹|\$/i);
  });

  it('sizes itself by its container so it never forces horizontal scrolling', () => {
    renderCard(success(usage));
    const card = screen.getByRole('region', { name: 'AI usage' });
    expect(card.className).toContain('@container');
    expect(card.className).toContain('min-w-0');
  });
});
