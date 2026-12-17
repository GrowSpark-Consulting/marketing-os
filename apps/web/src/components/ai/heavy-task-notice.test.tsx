import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import type { DataState } from '@/lib/api/hooks';
import {
  HeavyTaskNotice,
  type HeavyTaskAllowance,
  type HeavyTaskEstimate,
  type HeavyTaskNoticeProps,
} from './heavy-task-notice';

// Test fixtures only: made-up numbers in the display shape, not API data.
const estimate: HeavyTaskEstimate = { estimatedCredits: 1200, percentOfAllowance: 12 };
const allowance: HeavyTaskAllowance = { allowanceCredits: 10000, level: 'ok' };
const ok = (data: HeavyTaskEstimate): DataState<HeavyTaskEstimate> => ({ status: 'success', data });

function renderNotice(props: Partial<HeavyTaskNoticeProps> = {}) {
  const onContinue = vi.fn();
  const onCancel = vi.fn();
  const view = render(
    <HeavyTaskNotice
      open
      taskLabel="Sample heavy task"
      estimate={ok(estimate)}
      allowance={allowance}
      locale="en-IN"
      onContinue={onContinue}
      onCancel={onCancel}
      {...props}
    />,
  );
  return { ...view, onContinue, onCancel, user: userEvent.setup() };
}

const dialog = () => screen.getByRole('dialog', { hidden: true });
const continueButton = () => within(dialog()).getByRole('button', { name: 'Continue' });
const checkbox = () =>
  within(dialog()).getByRole('checkbox', { name: 'Don’t remind me for this task' });

function figure(label: string): string {
  return (
    within(dialog()).getByText(label, { selector: 'dt' }).nextElementSibling?.textContent ?? ''
  );
}

describe('HeavyTaskNotice', () => {
  it('shows the task, the estimated credits and the share of the allowance', () => {
    renderNotice({ taskDescription: 'Sample description of what the task does.' });
    expect(dialog().getAttribute('aria-labelledby')).toBeTruthy();
    expect(within(dialog()).getByText('This task uses more AI credits')).toBeTruthy();
    expect(within(dialog()).getByText('Sample heavy task')).toBeTruthy();
    expect(within(dialog()).getByText('Sample description of what the task does.')).toBeTruthy();
    expect(figure('Estimated credits')).toBe('1,200 credits');
    expect(figure('Share of monthly allowance')).toBe('12%');
    expect(continueButton()).toHaveProperty('disabled', false);
    expect(checkbox()).toHaveProperty('checked', false);
  });

  it('continues with dontRemind false by default', async () => {
    const { user, onContinue, onCancel } = renderNotice();
    await user.click(continueButton());
    expect(onContinue).toHaveBeenCalledExactlyOnceWith({ dontRemind: false });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('continues with dontRemind true when the box is ticked', async () => {
    const { user, onContinue } = renderNotice();
    await user.click(checkbox());
    expect(checkbox()).toHaveProperty('checked', true);
    await user.click(continueButton());
    expect(onContinue).toHaveBeenCalledExactlyOnceWith({ dontRemind: true });
  });

  it('reports the choice once, even on a double click', async () => {
    const { user, onContinue } = renderNotice();
    await user.dblClick(continueButton());
    expect(onContinue).toHaveBeenCalledTimes(1);
    expect(continueButton()).toHaveProperty('disabled', true);
  });

  it('saves nothing in browser storage', async () => {
    const { user } = renderNotice();
    await user.click(checkbox());
    await user.click(continueButton());
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
  });

  it('cancels with the Cancel button without continuing', async () => {
    const { user, onContinue, onCancel } = renderNotice();
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(onContinue).not.toHaveBeenCalled();
  });

  it('cancels with the close button and with Escape', async () => {
    const { user, onCancel } = renderNotice();
    await user.click(within(dialog()).getByRole('button', { name: 'Close' }));
    await user.keyboard('{Escape}');
    expect(onCancel).toHaveBeenCalledTimes(2);
  });

  it('disables Continue when the estimate is missing', async () => {
    const { user, onContinue } = renderNotice({
      estimate: ok({ estimatedCredits: null, percentOfAllowance: null }),
    });
    expect(within(dialog()).getByText('No estimate available')).toBeTruthy();
    expect(continueButton()).toHaveProperty('disabled', true);
    expect(checkbox()).toHaveProperty('disabled', true);
    await user.click(continueButton());
    expect(onContinue).not.toHaveBeenCalled();
  });

  it.each([
    ['NaN', Number.NaN],
    ['Infinity', Number.POSITIVE_INFINITY],
    ['a negative number', -5],
  ])('disables Continue for an invalid estimate (%s)', (_name, value) => {
    renderNotice({ estimate: ok({ estimatedCredits: value, percentOfAllowance: 3 }) });
    expect(continueButton()).toHaveProperty('disabled', true);
    expect(dialog().textContent).not.toMatch(/NaN|Infinity|-5/);
  });

  it('shows a loading state with Continue disabled', () => {
    renderNotice({ estimate: { status: 'loading' } });
    expect(within(dialog()).getByText('Estimating AI credits…')).toBeTruthy();
    expect(continueButton()).toHaveProperty('disabled', true);
    expect(checkbox()).toHaveProperty('disabled', true);
    // Cancel still works while it loads.
    expect(within(dialog()).getByRole('button', { name: 'Cancel' })).toHaveProperty(
      'disabled',
      false,
    );
  });

  it('shows a load error with a retry and Continue disabled', async () => {
    const onRetryEstimate = vi.fn();
    const { user } = renderNotice({
      onRetryEstimate,
      estimate: {
        status: 'error',
        error: new ApiRequestError({
          status: 503,
          code: 'SERVICE_UNAVAILABLE',
          message: 'Service unavailable.',
          requestId: null,
        }),
      },
    });
    expect(within(dialog()).getByRole('alert').textContent).toContain(
      'The estimate could not be loaded',
    );
    expect(continueButton()).toHaveProperty('disabled', true);
    await user.click(within(dialog()).getByRole('button', { name: 'Try again' }));
    expect(onRetryEstimate).toHaveBeenCalledTimes(1);
  });

  it("shows the server's share even when allowance information is missing", () => {
    renderNotice({ allowance: null });
    expect(figure('Estimated credits')).toBe('1,200 credits');
    expect(figure('Share of monthly allowance')).toBe('12%');
    expect(continueButton()).toHaveProperty('disabled', false);
  });

  it('shows "Not available" when the server sends no share', () => {
    renderNotice({ estimate: ok({ estimatedCredits: 1200, percentOfAllowance: Number.NaN }) });
    expect(figure('Share of monthly allowance')).toBe('Not available');
  });

  it('says there is no allowance when it is zero, instead of a percentage', () => {
    renderNotice({
      allowance: { allowanceCredits: 0, level: null },
      estimate: ok({ estimatedCredits: 1200, percentOfAllowance: Number.POSITIVE_INFINITY }),
    });
    expect(figure('Share of monthly allowance')).toBe('No monthly allowance set');
    expect(dialog().textContent).not.toMatch(/NaN|Infinity/);
  });

  it('shows the true share above 100% and says so in words', () => {
    renderNotice({ estimate: ok({ estimatedCredits: 13420, percentOfAllowance: 134.2 }) });
    expect(figure('Share of monthly allowance')).toBe('134%');
    expect(within(dialog()).getByText('More than your whole monthly allowance')).toBeTruthy();
    expect(continueButton()).toHaveProperty('disabled', false);
  });

  it('explains a used-up allowance but leaves the decision to the API', () => {
    renderNotice({ allowance: { allowanceCredits: 10000, level: 'reached' } });
    expect(within(dialog()).getByText('Your monthly AI allowance is used up')).toBeTruthy();
    expect(continueButton()).toHaveProperty('disabled', false);
  });

  it('disables Continue and the reminder box when the server says the task is blocked', () => {
    renderNotice({
      estimate: ok({ estimatedCredits: 1200, percentOfAllowance: 12, blocked: true }),
      allowance: { allowanceCredits: 10000, level: 'reached' },
    });
    expect(
      within(dialog()).getByText('Heavy AI tasks like this one are paused', { exact: false }),
    ).toBeTruthy();
    expect(continueButton()).toHaveProperty('disabled', true);
    expect(checkbox()).toHaveProperty('disabled', true);
  });

  it('hides "Don’t remind me" when the role cannot save it', () => {
    renderNotice({ allowDontRemind: false });
    expect(within(dialog()).queryByRole('checkbox')).toBeNull();
    expect(continueButton()).toHaveProperty('disabled', false);
  });

  it('is usable from the keyboard: Cancel first, then the box and Continue', async () => {
    const { user, onContinue } = renderNotice();
    // Focus starts on Cancel, the safe choice.
    expect(document.activeElement).toBe(within(dialog()).getByRole('button', { name: 'Cancel' }));
    checkbox().focus();
    await user.keyboard(' ');
    expect(checkbox()).toHaveProperty('checked', true);
    continueButton().focus();
    await user.keyboard('{Enter}');
    expect(onContinue).toHaveBeenCalledExactlyOnceWith({ dontRemind: true });
  });

  it('returns focus to the opener and starts fresh on the next opening', async () => {
    const onContinue = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setOpen(true);
            }}
          >
            Open notice
          </button>
          <HeavyTaskNotice
            open={open}
            taskLabel="Sample heavy task"
            estimate={ok(estimate)}
            allowance={allowance}
            locale="en-IN"
            onContinue={(choice) => {
              onContinue(choice);
              setOpen(false);
            }}
            onCancel={() => {
              setOpen(false);
            }}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Open notice' });

    await user.click(opener);
    await user.click(checkbox());
    await user.click(within(dialog()).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { hidden: true })?.hasAttribute('open')).toBe(false);
    expect(document.activeElement).toBe(opener);
    expect(onContinue).not.toHaveBeenCalled();

    // Opening again: the box is unticked and Continue works again.
    await user.click(opener);
    expect(checkbox()).toHaveProperty('checked', false);
    await user.click(continueButton());
    expect(onContinue).toHaveBeenCalledExactlyOnceWith({ dontRemind: false });
  });

  it('renders nothing inside the dialog while closed', () => {
    renderNotice({ open: false });
    expect(screen.queryByText('This task uses more AI credits')).toBeNull();
  });
});
