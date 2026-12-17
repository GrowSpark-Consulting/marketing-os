import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '@/lib/api/errors';
import { BrainEditor } from './brain-editor';
import { BrainFieldRow, type BrainFieldRowProps, type WriteWithAiResult } from './brain-field-row';
import { supportsWriteWithAi, type BrainEditorModel, type BrainField } from './brain-model';

const description: BrainField = {
  key: 'description',
  label: 'Description',
  kind: 'longText',
  required: true,
  accepted: 'A family dental clinic.',
  draft: null,
};

function controlled() {
  const calls: { resolve: (result: WriteWithAiResult) => void; reject: (error: Error) => void }[] =
    [];
  const fn = vi.fn(
    (_instruction?: string) =>
      new Promise<WriteWithAiResult>((resolve, reject) => {
        calls.push({ resolve, reject });
      }),
  );
  const settle = async (index: number, outcome: WriteWithAiResult | Error) => {
    await act(async () => {
      const call = calls[index];
      if (!call) throw new Error(`No call ${String(index)}`);
      if (outcome instanceof Error) call.reject(outcome);
      else call.resolve(outcome);
      await Promise.resolve();
    });
  };
  return { fn, settle };
}

function renderRow(props: Partial<BrainFieldRowProps> = {}) {
  return render(
    <BrainFieldRow
      field={description}
      canEdit
      onSave={vi.fn()}
      onDecideDraft={vi.fn()}
      onWriteWithAi={vi.fn(() => Promise.resolve<WriteWithAiResult>('drafted'))}
      {...props}
    />,
  );
}

const disabled = (element: HTMLElement) => (element as HTMLButtonElement).disabled;

describe('supportsWriteWithAi', () => {
  it('offers AI on text, long text and lists, not on URLs or read-only fields', () => {
    expect(supportsWriteWithAi(description)).toBe(true);
    expect(supportsWriteWithAi({ ...description, kind: 'text' })).toBe(true);
    expect(supportsWriteWithAi({ ...description, kind: 'list', accepted: [] })).toBe(true);
    expect(supportsWriteWithAi({ ...description, kind: 'url' })).toBe(false);
    expect(supportsWriteWithAi({ ...description, readOnly: true })).toBe(false);
  });
});

describe('Write with AI on a Brain field', () => {
  it('sends the optional instruction and shows a working state while the AI writes', async () => {
    const user = userEvent.setup();
    const { fn, settle } = controlled();
    renderRow({ onWriteWithAi: fn });

    await user.click(screen.getByRole('button', { name: 'Add AI instruction' }));
    await user.type(screen.getByRole('textbox', { name: 'AI writing instruction' }), 'Shorter');
    await user.click(screen.getByRole('button', { name: 'Generate draft' }));

    expect(fn).toHaveBeenCalledWith('Shorter');
    expect(screen.getByRole('status', { name: 'Writing Description…' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Writing/ })).toBeTruthy();
    await settle(0, 'drafted');
    expect(screen.queryByRole('status', { name: 'Writing Description…' })).toBeNull();
  });

  it('sends no instruction from the main button', async () => {
    const user = userEvent.setup();
    const onWriteWithAi = vi.fn(() => Promise.resolve<WriteWithAiResult>('drafted'));
    renderRow({ onWriteWithAi });
    await user.click(screen.getByRole('button', { name: 'Write with AI' }));
    expect(onWriteWithAi).toHaveBeenCalledWith(undefined);
  });

  it('never touches the accepted value: the result is an unaccepted draft beside it', () => {
    renderRow({ field: { ...description, draft: 'Friendly family dentistry in Anna Nagar.' } });
    expect(screen.getByText('A family dental clinic.')).toBeTruthy();
    const draft = screen.getByRole('region', { name: 'AI draft' });
    expect(within(draft).getByText('Friendly family dentistry in Anna Nagar.')).toBeTruthy();
    expect(within(draft).getByRole('button', { name: 'Accept' })).toBeTruthy();
    expect(within(draft).getByRole('button', { name: 'Reject' })).toBeTruthy();
  });

  it('sends one request for a double click', async () => {
    const user = userEvent.setup();
    const { fn, settle } = controlled();
    renderRow({ onWriteWithAi: fn });
    await user.dblClick(screen.getByRole('button', { name: 'Write with AI' }));
    expect(fn).toHaveBeenCalledTimes(1);
    await settle(0, 'drafted');
  });

  it('locks Accept, Reject and Save on the field while the AI writes', async () => {
    const user = userEvent.setup();
    const { fn, settle } = controlled();
    renderRow({ field: { ...description, draft: 'Older draft' }, onWriteWithAi: fn });

    await user.click(screen.getByRole('button', { name: 'Write with AI' }));
    expect(disabled(screen.getByRole('button', { name: 'Accept' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Reject' }))).toBe(true);
    await settle(0, 'drafted');
    expect(disabled(screen.getByRole('button', { name: 'Accept' }))).toBe(false);
  });

  it('keeps a hand edit in progress: the AI button is hidden while editing', async () => {
    const user = userEvent.setup();
    const onWriteWithAi = vi.fn();
    renderRow({ onWriteWithAi });
    await user.click(screen.getByRole('button', { name: 'Edit Description' }));
    await user.type(screen.getByRole('textbox', { name: 'Description' }), ' Open Sundays.');
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
    expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Description' }).value).toBe(
      'A family dental clinic. Open Sundays.',
    );
  });

  it('says so when the AI had nothing to write', async () => {
    const user = userEvent.setup();
    renderRow({ onWriteWithAi: () => Promise.resolve<WriteWithAiResult>('empty') });
    await user.click(screen.getByRole('button', { name: 'Write with AI' }));
    expect(screen.getByText(/The AI could not write anything for Description/)).toBeTruthy();
  });

  it('shows a failure with the reason and retries with the same instruction', async () => {
    const user = userEvent.setup();
    const { fn, settle } = controlled();
    renderRow({ onWriteWithAi: fn });

    await user.click(screen.getByRole('button', { name: 'Add AI instruction' }));
    await user.click(screen.getByRole('button', { name: 'More formal' }));
    await settle(
      0,
      new ApiRequestError({
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
        message: 'down',
        details: { reason: 'ai_paused' },
        requestId: 'r1',
      }),
    );
    const alert = screen.getByRole('alert');
    expect(within(alert).getByText('AI is paused, our team has been notified.')).toBeTruthy();

    await user.click(within(alert).getByRole('button', { name: 'Try again' }));
    expect(fn).toHaveBeenLastCalledWith('More formal');
    expect(fn).toHaveBeenCalledTimes(2);
    await settle(1, 'drafted');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is not offered to a member without edit rights, on read-only or URL fields, or without a handler', () => {
    const { rerender } = renderRow({ canEdit: false });
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
    rerender(
      <BrainFieldRow
        field={{ ...description, readOnly: true }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
        onWriteWithAi={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
    rerender(
      <BrainFieldRow
        field={{ ...description, kind: 'url' }}
        canEdit
        onSave={vi.fn()}
        onDecideDraft={vi.fn()}
        onWriteWithAi={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
    rerender(
      <BrainFieldRow field={description} canEdit onSave={vi.fn()} onDecideDraft={vi.fn()} />,
    );
    expect(screen.queryByRole('button', { name: 'Write with AI' })).toBeNull();
  });
});

describe('Write with AI in the Brain editor', () => {
  const model: BrainEditorModel = {
    sections: [
      {
        id: 'profile',
        title: 'Profile',
        fields: [
          description,
          {
            key: 'tagline',
            label: 'Tagline',
            kind: 'text',
            required: false,
            accepted: null,
            draft: 'Smile more',
          },
        ],
      },
    ],
    items: { service: [], offer: [], audience: [] },
  };

  it('routes the field, and shares the draft lock with Accept and Accept all', async () => {
    const user = userEvent.setup();
    const { fn, settle } = controlled();
    const onWriteFieldWithAi = vi.fn((_section: string, _key: string, instruction?: string) =>
      fn(instruction),
    );
    const onDecideDrafts = vi.fn();
    render(
      <BrainEditor
        model={model}
        canEdit
        currency="INR"
        locale="en-IN"
        onSaveField={vi.fn()}
        onDecideDrafts={onDecideDrafts}
        onSaveItem={vi.fn()}
        onDeleteItem={vi.fn()}
        onWriteFieldWithAi={onWriteFieldWithAi}
      />,
    );

    const [descriptionAi] = screen.getAllByRole('button', { name: 'Write with AI' });
    if (!descriptionAi) throw new Error('missing button');
    await user.click(descriptionAi);
    expect(onWriteFieldWithAi).toHaveBeenCalledWith('profile', 'description', undefined);

    // Another field's Accept, Accept all and the other Write with AI wait for this one.
    expect(disabled(screen.getByRole('button', { name: 'Accept all' }))).toBe(true);
    expect(disabled(screen.getByRole('button', { name: 'Accept' }))).toBe(true);
    for (const button of screen.getAllByRole('button', { name: /Write with AI|Writing/ })) {
      expect(disabled(button)).toBe(true);
    }
    await user.click(screen.getByRole('button', { name: 'Accept' }));
    expect(onDecideDrafts).not.toHaveBeenCalled();

    await settle(0, 'drafted');
    expect(disabled(screen.getByRole('button', { name: 'Accept all' }))).toBe(false);
  });
});
