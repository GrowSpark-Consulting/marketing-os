/** Planned ad spend per calendar month against the ad account's limit (day 18; D27). */
import { describe, expect, it } from 'vitest';
import { limitUsedText, monthlyExcess, overLimitText, type PlannedBudget } from './ad-spend.js';

const NOW = new Date('2026-12-27T10:00:00.000Z');
const daily = (rupees: number, start = '2026-12-27T10:00:00Z', end: string | null = null) =>
  budget('daily', rupees, start, end);
const total = (rupees: number, start: string, end: string) =>
  budget('lifetime', rupees, start, end);
function budget(
  type: PlannedBudget['type'],
  rupees: number,
  start: string,
  end: string | null,
): PlannedBudget {
  return {
    type,
    amountMinor: rupees * 100,
    start: new Date(start),
    end: end === null ? null : new Date(end),
    timezone: 'Asia/Kolkata',
  };
}
const over = (own: PlannedBudget, others: PlannedBudget[], limitRupees: number) => {
  const excess = monthlyExcess(own, others, limitRupees * 100, NOW);
  return excess === null ? null : [excess.month, excess.overMinor / 100, excess.withOthers];
};

describe('the monthly limit of an ad account', () => {
  it('adds up every campaign that runs in the same month', () => {
    // ₹1,000 a day is ₹31,000 in a long month.
    expect(over(daily(1000), [], 31_000)).toBeNull();
    expect(over(daily(1000), [], 30_000)).toEqual(['2027-01', 1000, false]);
    expect(over(daily(1000), [daily(500)], 46_500)).toBeNull();
    expect(over(daily(1000), [daily(500)], 46_499)).toEqual(['2027-01', 1, true]);
    expect(over(daily(1000), [daily(500), daily(100)], 46_500)).toEqual(['2027-01', 3100, true]);
  });

  it('compares month by month: campaigns that never run together are not added up', () => {
    const january = total(30_000, '2027-01-01T00:00:00Z', '2027-01-30T18:30:00Z');
    const march = daily(1000, '2027-03-01T00:00:00Z', '2027-03-30T18:30:00Z');
    expect(over(january, [march], 30_000)).toBeNull();
    expect(over(march, [january], 30_000)).toBeNull();
    // An open-ended campaign meets the one in March.
    expect(over(daily(100), [march], 30_000)).toEqual(['2027-03', 3100, true]);
  });

  it('counts only the months this campaign runs in, from now on', () => {
    const last = daily(5000, '2026-10-01T00:00:00Z', '2026-11-30T00:00:00Z');
    expect(over(daily(1000), [last], 31_000)).toBeNull();
    // Too much elsewhere does not blame a campaign that is not part of it.
    const february = daily(5000, '2027-02-01T00:00:00Z', '2027-02-28T00:00:00Z');
    expect(over(total(100, '2027-01-01T00:00:00Z', '2027-01-05T00:00:00Z'), [february], 1000)).toBe(
      null,
    );
    // One that has been running for years is still counted.
    expect(over(daily(500), [daily(1000, '2023-01-01T00:00:00Z')], 40_000)).toEqual([
      '2027-01',
      6500,
      true,
    ]);
    // One that starts long after this one, too.
    expect(over(daily(500), [daily(1000, '2028-02-01T00:00:00Z')], 40_000)?.[1]).toBe(6500);
  });

  it('counts what was spent for the days that are over, and the plan for the rest (day 20)', () => {
    // 27 December: four more days after today.
    const left = (beforeRupees: number, onDayRupees: number, limitRupees: number, day = 27) => {
      const actual = {
        day: `2026-12-${String(day)}`,
        beforeMinor: beforeRupees * 100,
        onDayMinor: onDayRupees * 100,
      };
      const last = daily(1000, '2026-12-01T00:00:00Z', '2026-12-31T18:00:00Z');
      const excess = monthlyExcess(last, [], limitRupees * 100, NOW, actual);
      return excess === null ? null : [excess.overMinor / 100, excess.spentMinor / 100];
    };
    // 20,000 spent, 1,000 today, 4,000 to come: not the 31,000 of a whole month.
    expect(left(20_000, 0, 25_000)).toBeNull();
    expect(left(20_000, 0, 24_999)).toEqual([1, 20_000]);
    // Today counts once: the plan, or what was spent when that is more.
    expect(left(20_000, 600, 25_000)).toBeNull();
    expect(left(20_000, 1500, 25_000)).toEqual([500, 21_500]);
    // Numbers of yesterday: today is still planned.
    expect(left(19_000, 1000, 25_000, 26)).toBeNull();
    expect(left(19_000, 1000, 24_999, 26)).toEqual([1, 20_000]);
  });

  it('what was spent this month says nothing about the months after it (day 20)', () => {
    const actual = { day: '2026-12-27', beforeMinor: 90_000_00, onDayMinor: 0 };
    const january = daily(1000, '2027-01-01T00:00:00Z');
    expect(monthlyExcess(january, [], 31_000_00, NOW, actual)).toBeNull();
  });

  it('says by how much, in plain words', () => {
    const limit = { amountMinor: 3_000_000, currency: 'INR' };
    const alone = monthlyExcess(daily(1000), [], limit.amountMinor, NOW);
    const both = monthlyExcess(daily(1000), [daily(500)], limit.amountMinor, NOW);
    if (alone === null || both === null) throw new Error('expected an excess');
    expect(overLimitText(alone, limit)).toBe(
      'This would exceed your ₹30,000 monthly limit by ₹1,000: up to ₹31,000 in January 2027.',
    );
    expect(overLimitText(both, limit)).toBe(
      'This would exceed your ₹30,000 monthly limit by ₹16,500: up to ₹46,500 in January 2027, together with your other campaigns.',
    );
    expect(limitUsedText({ amountMinor: 3_050_000, currency: 'INR' }, limit)).toBe(
      'This ad account has spent ₹30,500 of its ₹30,000 monthly limit, so nothing more can run this month.',
    );
  });
});
