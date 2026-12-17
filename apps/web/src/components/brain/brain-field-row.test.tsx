import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { BrainFieldRow } from './brain-field-row';
import type { BrainField } from './brain-model';

const tagline: BrainField = {
  key: 'tagline',
  label: 'Tagline',
  kind: 'text',
  required: true,
  accepted: 'Grow with us',
  draft: null,
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('BrainFieldRow', () => {
  it('shows the accepted value, and marks a required field that is empty as missing', () => {
    const { rerender } = render(
      <BrainFieldRow field={tagline} canEdit onSave={vi.fn()} onDecideDraft={vi.fn()} />,
    );
    expect(screen.getByText('Grow with us')).toBeTruthy();
    expect(screen.queryByText('Missing')).toBeNull();

    rerender(
      <BrainFieldRow
        field={{ ...tagline, accepted: null }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
      />,
    );
    expect(screen.getByText('Not filled in')).toBeTruthy();
    expect(screen.getByText('Missing')).toBeTruthy();
  });

  it('keeps the accepted value visible beside a pending AI draft, and sends Accept or Reject', async () => {
    const user = userEvent.setup();
    const onDecideDraft = vi.fn();
    render(
      <BrainFieldRow
        field={{ ...tagline, draft: 'Marketing that grows your business' }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={onDecideDraft}
      />,
    );

    expect(screen.getByText('Grow with us')).toBeTruthy();
    const draft = screen.getByRole('region', { name: 'AI draft' });
    expect(within(draft).getByText('Marketing that grows your business')).toBeTruthy();

    await user.click(within(draft).getByRole('button', { name: 'Accept' }));
    expect(onDecideDraft).toHaveBeenLastCalledWith('accept');
    await user.click(within(draft).getByRole('button', { name: 'Reject' }));
    expect(onDecideDraft).toHaveBeenLastCalledWith('reject');
  });

  it('sends Accept once on a double click while the first request is running', async () => {
    const user = userEvent.setup();
    const request = deferred();
    const onDecideDraft = vi.fn(() => request.promise);
    render(
      <BrainFieldRow
        field={{ ...tagline, draft: 'New tagline' }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={onDecideDraft}
      />,
    );

    const accept = screen.getByRole('button', { name: 'Accept' });
    await user.dblClick(accept);
    expect(onDecideDraft).toHaveBeenCalledTimes(1);
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    request.resolve();
  });

  it('edits a text field by hand and saves the trimmed value', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<BrainFieldRow field={tagline} canEdit onSave={onSave} onDecideDraft={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Edit Tagline' }));
    const input = screen.getByRole('textbox', { name: 'Tagline' });
    expect((input as HTMLInputElement).value).toBe('Grow with us');
    await user.clear(input);
    await user.type(input, '  Local marketing, done for you  ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledWith('Local marketing, done for you');
    expect(screen.queryByRole('textbox', { name: 'Tagline' })).toBeNull();
  });

  it('edits a list field one entry per line and drops empty lines', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(
      <BrainFieldRow
        field={{
          key: 'languages',
          label: 'Languages',
          kind: 'list',
          required: false,
          accepted: ['English'],
          draft: null,
        }}
        canEdit
        onSave={onSave}
        onDecideDraft={vi.fn()}
      />,
    );
    expect(screen.getByText('English')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Edit Languages' }));
    const input = screen.getByRole('textbox', { name: 'Languages' });
    await user.type(input, '{enter}{enter}Tamil ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onSave).toHaveBeenCalledWith(['English', 'Tamil']);
  });

  it('keeps the form open and shows the error when saving fails', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(() =>
      Promise.reject(
        new ApiRequestError({
          status: 400,
          code: 'VALIDATION_ERROR',
          message: 'Tagline is too long.',
          requestId: 'req-1',
        }),
      ),
    );
    render(<BrainFieldRow field={tagline} canEdit onSave={onSave} onDecideDraft={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Edit Tagline' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(screen.getByRole('alert').textContent).toBe('Tagline is too long.');
    expect(screen.getByRole('textbox', { name: 'Tagline' })).toBeTruthy();
  });

  it('cancels an edit without saving', async () => {
    const user = userEvent.setup();
    const onSave = vi.fn();
    render(<BrainFieldRow field={tagline} canEdit onSave={onSave} onDecideDraft={vi.fn()} />);

    await user.click(screen.getByRole('button', { name: 'Edit Tagline' }));
    await user.type(screen.getByRole('textbox', { name: 'Tagline' }), ' changed');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText('Grow with us')).toBeTruthy();
  });

  it('gives a member without edit rights no Edit, Accept or Reject, but still shows the draft', () => {
    render(
      <BrainFieldRow
        field={{ ...tagline, draft: 'Draft tagline' }}
        canEdit={false}
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
      />,
    );
    expect(screen.getByText('Draft tagline')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never offers a hand edit on a read-only (scanned) field', () => {
    render(
      <BrainFieldRow
        field={{
          ...tagline,
          key: 'platform',
          label: 'Website platform',
          readOnly: true,
          accepted: 'WordPress',
        }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
      />,
    );
    expect(screen.getByText('WordPress')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('locks Accept and Reject while a hand edit of the same field is saving', async () => {
    const user = userEvent.setup();
    const request = deferred();
    const onDecideDraft = vi.fn();
    render(
      <BrainFieldRow
        field={{ ...tagline, draft: 'AI tagline' }}
        canEdit
        onSave={() => request.promise}
        onDecideDraft={onDecideDraft}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit Tagline' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const accept = screen.getByRole('button', { name: 'Accept' });
    expect((accept as HTMLButtonElement).disabled).toBe(true);
    await user.click(accept);
    expect(onDecideDraft).not.toHaveBeenCalled();
    request.resolve();
  });

  it('locks Save while the draft decision for the same field is running', async () => {
    const user = userEvent.setup();
    const request = deferred();
    const onSave = vi.fn();
    render(
      <BrainFieldRow
        field={{ ...tagline, draft: 'AI tagline' }}
        canEdit
        onSave={onSave}
        onDecideDraft={() => request.promise}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Edit Tagline' }));
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    const save = screen.getByRole('button', { name: 'Save' });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    request.resolve();
  });

  it('shows repeated list entries without dropping any', () => {
    render(
      <BrainFieldRow
        field={{
          key: 'areas',
          label: 'Areas served',
          kind: 'list',
          required: false,
          accepted: ['Chennai', 'Chennai'],
          draft: null,
        }}
        canEdit={false}
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
      />,
    );
    expect(screen.getAllByText('Chennai')).toHaveLength(2);
  });
});
