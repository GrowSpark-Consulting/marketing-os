import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { WriteWithAiButton } from './write-with-ai-button';

describe('WriteWithAiButton', () => {
  it('calls onRequestDraft without instruction on primary click', async () => {
    const user = userEvent.setup();
    const onRequestDraft = vi.fn();
    render(<WriteWithAiButton onRequestDraft={onRequestDraft} />);
    await user.click(screen.getByRole('button', { name: 'Write with AI' }));
    expect(onRequestDraft).toHaveBeenCalledExactlyOnceWith(undefined);
  });

  it('submits a custom instruction when the instruction panel is opened', async () => {
    const user = userEvent.setup();
    const onRequestDraft = vi.fn();
    render(<WriteWithAiButton onRequestDraft={onRequestDraft} />);

    await user.click(screen.getByRole('button', { name: 'Add AI instruction' }));
    const input = screen.getByLabelText('AI writing instruction');
    await user.type(input, '  Translate into Tamil  ');
    await user.click(screen.getByRole('button', { name: 'Generate draft' }));

    expect(onRequestDraft).toHaveBeenCalledExactlyOnceWith('Translate into Tamil');
  });

  it('submits a preset instruction when clicked', async () => {
    const user = userEvent.setup();
    const onRequestDraft = vi.fn();
    render(
      <WriteWithAiButton
        onRequestDraft={onRequestDraft}
        instructions={['Make shorter', 'Translate into Tamil']}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Add AI instruction' }));
    await user.click(screen.getByRole('button', { name: 'Make shorter' }));

    expect(onRequestDraft).toHaveBeenCalledExactlyOnceWith('Make shorter');
  });

  it('disables buttons and prevents duplicate triggers while working', async () => {
    const user = userEvent.setup();
    const onRequestDraft = vi.fn();
    render(<WriteWithAiButton onRequestDraft={onRequestDraft} working />);

    const button = screen.getByRole('button', { name: 'Writing…' });
    expect(button).toHaveProperty('disabled', true);
    expect(button.getAttribute('aria-busy')).toBe('true');

    await user.click(button);
    expect(onRequestDraft).not.toHaveBeenCalled();
  });

  it('shows inline error message when provided', () => {
    render(<WriteWithAiButton onRequestDraft={vi.fn()} errorMessage="Could not start draft." />);
    expect(screen.getByRole('alert').textContent).toBe('Could not start draft.');
  });
});
