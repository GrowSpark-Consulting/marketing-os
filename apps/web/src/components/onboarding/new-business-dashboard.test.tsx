import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NewBusinessDashboard } from './new-business-dashboard';
import { NextStepsChecklist, type NextStep } from './next-steps-checklist';
import { OnboardingConnectStep } from './onboarding-connect-step';

// Test fixtures only (UI types); the real items come from GET …/dashboard/summary.
const STEPS: NextStep[] = [
  { id: 'brain', label: 'Answer the onboarding questions', done: true },
  {
    id: 'phone',
    label: 'Add your phone number',
    description: 'You skipped this in onboarding.',
    done: false,
    href: '/b/1/brain',
    actionLabel: 'Add phone',
  },
  { id: 'facebook', label: 'Connect Facebook', done: false },
];

describe('NextStepsChecklist', () => {
  it('counts the steps the server sent and links the open ones', () => {
    render(<NextStepsChecklist state={{ status: 'ready', steps: STEPS }} canAct />);
    expect(screen.getByText('1 of 3 done')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('1');

    const list = screen.getByRole('list', { name: 'Next steps' });
    expect(within(list).getByText(/Answer the onboarding questions/).textContent).toContain(
      '(done)',
    );
    expect(
      within(list)
        .getByRole('link', { name: /Add phone/ })
        .getAttribute('href'),
    ).toBe('/b/1/brain');
    // No screen yet: no link.
    expect(within(list).getAllByRole('link')).toHaveLength(1);
  });

  it('hides the links for a Viewer', () => {
    render(<NextStepsChecklist state={{ status: 'ready', steps: STEPS }} canAct={false} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText(/Ask an Owner or Admin/)).toBeTruthy();
  });

  it('says when everything is done', () => {
    render(
      <NextStepsChecklist
        state={{ status: 'ready', steps: [{ id: 'a', label: 'A', done: true }] }}
        canAct
      />,
    );
    expect(screen.getByText('You are all set')).toBeTruthy();
  });

  it('shows loading and a retryable error', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    const { rerender } = render(<NextStepsChecklist state={{ status: 'loading' }} canAct />);
    expect(screen.getByRole('status').textContent).toContain('Loading next steps…');

    rerender(
      <NextStepsChecklist
        state={{ status: 'error', message: 'We could not load your next steps.', onRetry }}
        canAct
      />,
    );
    expect(screen.getByRole('alert').textContent).toContain('We could not load your next steps.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe('NewBusinessDashboard', () => {
  it('welcomes the business, shows no metrics and links the built modules', () => {
    render(
      <NewBusinessDashboard
        businessName="Smile Dental"
        nextSteps={{ status: 'ready', steps: STEPS }}
        modules={[
          { id: 'approvals', name: 'Approvals', href: '/b/1/approvals' },
          { id: 'meta-ads', name: 'Meta Ads' },
        ]}
        canAct
      />,
    );
    expect(screen.getByRole('heading', { level: 1, name: 'Welcome, Smile Dental' })).toBeTruthy();
    expect(screen.getByText('Nothing to report yet')).toBeTruthy();
    // No fake numbers anywhere: the only digits are the checklist count.
    const text = document.body.textContent;
    expect(text.replace('1 of 3 done', '')).not.toMatch(/\d/);

    expect(screen.getByRole('link', { name: 'Approvals' }).getAttribute('href')).toBe(
      '/b/1/approvals',
    );
    expect(screen.getByText('Meta Ads').closest('div')?.textContent).toContain('Coming soon');
  });

  it('can use an h2 inside another page', () => {
    render(
      <NewBusinessDashboard
        businessName="Smile Dental"
        nextSteps={{ status: 'loading' }}
        modules={[]}
        canAct
        headingLevel="h2"
      />,
    );
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'Welcome, Smile Dental' })).toBeTruthy();
  });
});

describe('OnboardingConnectStep', () => {
  it('goes on to the dashboard, with Facebook marked coming soon until it is built', async () => {
    const user = userEvent.setup();
    const onContinue = vi.fn();
    render(<OnboardingConnectStep onContinue={onContinue} />);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: /Connect Facebook/ }).disabled,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Go to dashboard' }));
    expect(onContinue).toHaveBeenCalledTimes(1);
  });
});
