import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { AiDraftBadge } from './ai-draft-badge';

describe('AiDraftBadge', () => {
  it('identifies the AI draft and triggers Accept and Reject callbacks', async () => {
    const user = userEvent.setup();
    const onAccept = vi.fn();
    const onReject = vi.fn();

    render(
      <AiDraftBadge
        draftText="Friendly dental care for every family."
        onAccept={onAccept}
        onReject={onReject}
      />,
    );

    expect(screen.getByRole('region', { name: 'AI draft' })).toBeTruthy();
    expect(screen.getByText('Friendly dental care for every family.')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onAccept).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(onReject).toHaveBeenCalledTimes(1);
  });

  it('preserves original field text until Accept is clicked and discards on Reject', async () => {
    const user = userEvent.setup();
    function FieldWithDraft() {
      const [value, setValue] = useState('Original text');
      const [draft, setDraft] = useState<string | null>('Suggested AI draft');
      return (
        <div>
          <textarea aria-label="Description" value={value} readOnly />
          {draft && (
            <AiDraftBadge
              draftText={draft}
              onAccept={() => {
                setValue(draft);
                setDraft(null);
              }}
              onReject={() => {
                setDraft(null);
              }}
            />
          )}
        </div>
      );
    }

    const { rerender } = render(<FieldWithDraft />);
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Original text');
    await user.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe('Original text');
    expect(screen.queryByRole('region', { name: 'AI draft' })).toBeNull();

    // Fresh instance: Accept applies draft.
    rerender(<FieldWithDraft key="second" />);
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(screen.getByLabelText<HTMLTextAreaElement>('Description').value).toBe(
      'Suggested AI draft',
    );
  });

  it('disables Accept and Reject when busy', () => {
    render(<AiDraftBadge draftText="Draft" onAccept={vi.fn()} onReject={vi.fn()} busy />);
    expect(screen.getByRole('button', { name: 'Accept' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Reject' })).toHaveProperty('disabled', true);
  });

  it('shows the draft without Accept and Reject when read-only', () => {
    render(<AiDraftBadge draftText="Draft text" onAccept={vi.fn()} onReject={vi.fn()} readOnly />);
    expect(screen.getByRole('region', { name: 'AI draft' })).toBeTruthy();
    expect(screen.getByText('Draft text')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
