import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { BrainEditor, type BrainEditorProps } from './brain-editor';
import type { BrainEditorModel } from './brain-model';

const model: BrainEditorModel = {
  sections: [
    {
      id: 'profile',
      title: 'Profile',
      fields: [
        {
          key: 'name',
          label: 'Business name',
          kind: 'text',
          required: true,
          accepted: 'GrowSpark',
          draft: null,
        },
        {
          key: 'description',
          label: 'Description',
          kind: 'longText',
          required: true,
          accepted: null,
          draft: 'Marketing for local businesses.',
        },
      ],
    },
    {
      id: 'tone',
      title: 'Tone',
      fields: [
        {
          key: 'voice',
          label: 'Voice',
          kind: 'text',
          required: false,
          accepted: 'Warm',
          draft: null,
        },
      ],
    },
  ],
  items: {
    service: [{ id: 's1', status: 'draft', title: 'SEO audit', description: null, price: null }],
    offer: [],
    audience: [],
  },
};

function renderEditor(props: Partial<BrainEditorProps> = {}) {
  const handlers = {
    onSaveField: vi.fn(),
    onDecideDrafts: vi.fn(),
    onSaveItem: vi.fn(),
    onDeleteItem: vi.fn(),
  };
  render(
    <BrainEditor model={model} canEdit currency="INR" locale="en-IN" {...handlers} {...props} />,
  );
  return handlers;
}

describe('BrainEditor', () => {
  it('shows every section and list, with navigation to each', () => {
    renderEditor();
    const nav = screen.getByRole('navigation', { name: 'Brain sections' });
    for (const name of ['Profile', 'Tone', 'Services', 'Offers', 'Audiences']) {
      expect(within(nav).getByRole('link', { name: new RegExp(name) })).toBeTruthy();
      expect(screen.getByRole('heading', { name })).toBeTruthy();
    }
    expect(
      within(nav)
        .getByRole('link', { name: /Profile/ })
        .getAttribute('href'),
    ).toBe('#brain-section-profile');
  });

  it('lists required fields that are still missing; a draft alone does not fill one', () => {
    renderEditor();
    const status = screen.getByRole('status', { name: 'Brain completeness' });
    expect(within(status).getByText('1 required field missing')).toBeTruthy();
    expect(within(status).getByRole('link', { name: 'Description' }).getAttribute('href')).toBe(
      '#brain-section-profile',
    );
  });

  it('says so when every required field is filled in', () => {
    renderEditor({
      model: {
        ...model,
        sections: model.sections.filter((section) => section.id === 'tone'),
        items: { service: [], offer: [], audience: [] },
      },
    });
    expect(screen.getByText('All required fields are filled in')).toBeTruthy();
    expect(screen.queryByText(/waiting for review/)).toBeNull();
  });

  it('accepts every pending draft at once', async () => {
    const user = userEvent.setup();
    const { onDecideDrafts } = renderEditor();

    expect(screen.getByText('2 AI drafts waiting for review')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Accept all' }));

    expect(onDecideDrafts).toHaveBeenCalledWith('accept', [
      { type: 'field', sectionId: 'profile', key: 'description' },
      { type: 'item', kind: 'service', id: 's1' },
    ]);
  });

  it('asks before rejecting every draft', async () => {
    const user = userEvent.setup();
    const { onDecideDrafts } = renderEditor();

    await user.click(screen.getByRole('button', { name: 'Reject all' }));
    expect(onDecideDrafts).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Reject all 2 AI drafts?' });
    await user.click(within(dialog).getByRole('button', { name: 'Reject all' }));

    expect(onDecideDrafts).toHaveBeenCalledWith('reject', [
      { type: 'field', sectionId: 'profile', key: 'description' },
      { type: 'item', kind: 'service', id: 's1' },
    ]);
  });

  it('routes one field draft, one item draft and a hand edit to the right target', async () => {
    const user = userEvent.setup();
    const { onDecideDrafts, onSaveField } = renderEditor();

    const fieldDraft = screen.getByRole('region', { name: 'AI draft' });
    await user.click(within(fieldDraft).getByRole('button', { name: 'Accept' }));
    expect(onDecideDrafts).toHaveBeenLastCalledWith('accept', [
      { type: 'field', sectionId: 'profile', key: 'description' },
    ]);

    const item = screen.getByRole('listitem', { name: 'SEO audit' });
    await user.click(within(item).getByRole('button', { name: 'Reject' }));
    expect(onDecideDrafts).toHaveBeenLastCalledWith('reject', [
      { type: 'item', kind: 'service', id: 's1' },
    ]);

    await user.click(screen.getByRole('button', { name: 'Edit Voice' }));
    const voice = screen.getByRole('textbox', { name: 'Voice' });
    await user.clear(voice);
    await user.type(voice, 'Friendly');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(onSaveField).toHaveBeenCalledWith('tone', 'voice', 'Friendly');
  });

  it('is read-only for a member without edit rights, with drafts still visibly marked', () => {
    renderEditor({ canEdit: false });
    expect(screen.getByText(/You can view the Business Brain/)).toBeTruthy();
    expect(screen.getByText('2 AI drafts waiting for review')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });
});
