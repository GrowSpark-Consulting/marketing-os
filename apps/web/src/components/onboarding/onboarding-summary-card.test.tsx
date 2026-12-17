import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import type { OnboardingAnswer, OnboardingQuestion } from './onboarding-model';
import { OnboardingSummaryCard } from './onboarding-summary-card';

// Test fixtures only (UI types).
const QUESTIONS: OnboardingQuestion[] = [
  { id: 'name', prompt: 'Name?', label: 'Business name', kind: 'plain', required: true },
  { id: 'website', prompt: 'Website?', label: 'Website', kind: 'url', required: false },
  {
    id: 'goal',
    prompt: 'Goal?',
    label: 'Main goal',
    kind: 'choice',
    required: true,
    options: [{ value: 'leads', label: 'Get more leads' }],
  },
];

const COMPLETE: Record<string, OnboardingAnswer> = {
  name: { status: 'answered', value: 'Smile Dental', source: 'typed' },
  website: { status: 'skipped' },
  goal: { status: 'answered', value: 'leads', source: 'chip' },
};

function renderCard(
  answers: Record<string, OnboardingAnswer> = COMPLETE,
  onFinish: () => Promise<void> = () => Promise.resolve(),
  canEdit = true,
) {
  const onEdit = vi.fn(() => Promise.resolve());
  render(
    <OnboardingSummaryCard
      questions={QUESTIONS}
      answers={answers}
      canEdit={canEdit}
      onEdit={onEdit}
      onFinish={onFinish}
    />,
  );
  return { onEdit };
}

describe('OnboardingSummaryCard', () => {
  it('lists every answer with chip labels and marks skipped ones', () => {
    renderCard();
    expect(screen.getByText('Smile Dental')).toBeTruthy();
    expect(screen.getByText('Get more leads')).toBeTruthy();
    expect(screen.getByText(/Skipped: it will be in your next steps/)).toBeTruthy();
  });

  it('cannot finish until the required questions are answered', () => {
    renderCard({ name: { status: 'answered', value: 'Smile Dental', source: 'typed' } });
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm and finish' }).disabled,
    ).toBe(true);
    expect(screen.getByText('Answer Main goal to finish.')).toBeTruthy();
  });

  it('opens a question again with Edit', async () => {
    const user = userEvent.setup();
    const { onEdit } = renderCard();
    await user.click(screen.getByRole('button', { name: 'Edit Main goal' }));
    expect(onEdit).toHaveBeenCalledWith('goal');
  });

  it('finishes once, even when clicked twice, then locks', async () => {
    const user = userEvent.setup();
    let resolve: () => void = () => undefined;
    const onFinish = vi.fn(
      () =>
        new Promise<void>((resolvePromise) => {
          resolve = resolvePromise;
        }),
    );
    renderCard(COMPLETE, onFinish);
    await user.click(screen.getByRole('button', { name: 'Confirm and finish' }));
    const finishing = screen.getByRole<HTMLButtonElement>('button', { name: 'Finishing…' });
    expect(finishing.disabled).toBe(true);
    await user.click(finishing);
    expect(onFinish).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolve();
      await Promise.resolve();
    });
    expect(screen.getByRole('status').textContent).toContain('Onboarding finished');
    expect(screen.queryByRole('button', { name: /finish/i })).toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Edit Business name' }).disabled,
    ).toBe(true);
  });

  it('shows a failure and allows another try', async () => {
    const user = userEvent.setup();
    const onFinish = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(
        new ApiRequestError({ status: 409, code: 'CONFLICT', message: 'x', requestId: 'r' }),
      )
      .mockResolvedValueOnce(undefined);
    renderCard(COMPLETE, onFinish);
    await user.click(screen.getByRole('button', { name: 'Confirm and finish' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Confirm and finish' }));
    expect((await screen.findByRole('status')).textContent).toContain('Onboarding finished');
    expect(onFinish).toHaveBeenCalledTimes(2);
  });

  it('is read-only for a Viewer', () => {
    renderCard(COMPLETE, () => Promise.resolve(), false);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/Ask an Owner, Admin or Editor/)).toBeTruthy();
  });
});
