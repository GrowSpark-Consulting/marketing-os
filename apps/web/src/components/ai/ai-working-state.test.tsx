import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { AiWorkingState } from './ai-working-state';

describe('AiWorkingState', () => {
  it('renders nothing in idle phase', () => {
    const { container } = render(<AiWorkingState phase="idle" taskLabel="Drafting copy" />);
    expect(container.firstChild).toBeNull();
  });

  it('shows working state without fake percentage when progressPercent is omitted', () => {
    render(
      <AiWorkingState
        phase="working"
        taskLabel="Drafting website copy"
        statusLabel="Working on it…"
      />,
    );
    const status = screen.getByRole('status', { name: 'Drafting website copy' });
    expect(status.getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Working on it…')).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect(status.textContent).not.toMatch(/%/);
  });

  it('shows progressbar and percentage only when progressPercent is explicitly supplied', () => {
    render(
      <AiWorkingState
        phase="working"
        taskLabel="Generating pages"
        progressPercent={64}
        locale="en-IN"
      />,
    );
    const bar = screen.getByRole('progressbar', { name: 'Generating pages' });
    expect(bar.getAttribute('aria-valuenow')).toBe('64');
    expect(screen.getByText('64%')).toBeTruthy();
  });

  it('shows completed state', () => {
    render(
      <AiWorkingState
        phase="completed"
        taskLabel="Draft ready"
        statusLabel="Review the draft below."
      />,
    );
    const status = screen.getByRole('status', { name: 'Draft ready' });
    expect(status.getAttribute('aria-busy')).toBeNull();
    expect(screen.getByText('Review the draft below.')).toBeTruthy();
  });

  it('shows failed state with alert role and retry action', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(
      <AiWorkingState
        phase="failed"
        taskLabel="Could not generate draft"
        errorMessage="Temporary service issue."
        onRetry={onRetry}
      />,
    );
    expect(screen.getByRole('alert', { name: 'Could not generate draft' })).toBeTruthy();
    expect(screen.getByText('Temporary service issue.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('calls onCancel when Cancel is clicked during working phase', async () => {
    const user = userEvent.setup();
    const onCancel = vi.fn();
    render(<AiWorkingState phase="working" taskLabel="Drafting copy" onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});
