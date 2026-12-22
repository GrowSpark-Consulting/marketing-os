import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MAX_CUSTOM_FIELDS, type CustomFieldDefinition } from './contact-model';
import { CustomFieldSettings, type CustomFieldSettingsProps } from './custom-field-settings';
import { DEFINITIONS } from './test-fixtures';

function renderSettings(props: Partial<CustomFieldSettingsProps> = {}) {
  const handlers = { onCreate: vi.fn(), onDelete: vi.fn() };
  render(<CustomFieldSettings definitions={DEFINITIONS} canManage {...handlers} {...props} />);
  return handlers;
}

describe('CustomFieldSettings', () => {
  it('lists fields with their type and how many of 50 are used', () => {
    renderSettings();
    expect(screen.getByText('3 of 50 custom fields used.')).toBeTruthy();
    expect(screen.getByRole('listitem', { name: 'Budget' }).textContent).toContain('Single choice');
  });

  it('adds a single-choice field with its choices', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderSettings();
    await user.type(screen.getByRole('textbox', { name: 'Field name' }), 'Size');
    await user.selectOptions(screen.getByRole('combobox', { name: 'Type' }), 'single_choice');
    await user.type(screen.getByRole('textbox', { name: 'Choices' }), 'Small{Enter}Large');
    await user.click(screen.getByRole('button', { name: 'Add field' }));
    expect(onCreate).toHaveBeenCalledWith({
      label: 'Size',
      type: 'single_choice',
      choices: ['Small', 'Large'],
    });
  });

  it('refuses a duplicate name', async () => {
    const user = userEvent.setup();
    const { onCreate } = renderSettings();
    await user.type(screen.getByRole('textbox', { name: 'Field name' }), 'budget');
    await user.click(screen.getByRole('button', { name: 'Add field' }));
    expect(screen.getByText('A field with this name already exists.')).toBeTruthy();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('stops adding at the limit of 50', () => {
    const full: CustomFieldDefinition[] = Array.from({ length: MAX_CUSTOM_FIELDS }, (_, i) => ({
      id: `f${String(i)}`,
      label: `Field ${String(i)}`,
      type: 'text',
    }));
    renderSettings({ definitions: full });
    expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
    expect(screen.getByText(/reached the limit of 50/)).toBeTruthy();
  });

  it('is read-only without business settings permission', () => {
    renderSettings({ canManage: false });
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add field' })).toBeNull();
  });
});

describe('CustomFieldSettings: editing and order', () => {
  function renderEditable(props: Partial<CustomFieldSettingsProps> = {}) {
    const handlers = { onCreate: vi.fn(), onDelete: vi.fn(), onUpdate: vi.fn(), onMove: vi.fn() };
    render(<CustomFieldSettings definitions={DEFINITIONS} canManage {...handlers} {...props} />);
    return handlers;
  }

  it('renames a field', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditable();
    await user.click(screen.getByRole('button', { name: 'Edit Visits' }));
    const dialog = screen.getByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: 'Field name' });
    await user.clear(name);
    await user.type(name, 'Visits this year');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onUpdate).toHaveBeenCalledWith('f-visits', { label: 'Visits this year' });
  });

  it('renames, removes and adds choices, keeping which choice each one was', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditable();
    await user.click(screen.getByRole('button', { name: 'Edit Budget' }));
    const dialog = screen.getByRole('dialog');
    const first = within(dialog).getByRole('textbox', { name: 'Choice 1' });
    await user.clear(first);
    await user.type(first, 'Small');
    await user.click(within(dialog).getByRole('button', { name: 'Remove choice 2' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add choice' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Choice 2' }), 'Medium');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onUpdate).toHaveBeenCalledWith('f-budget', {
      label: 'Budget',
      choices: [
        { originalIndex: 0, label: 'Small' },
        { originalIndex: null, label: 'Medium' },
      ],
    });
  });

  it('refuses a name another field has, and repeated choices', async () => {
    const user = userEvent.setup();
    const { onUpdate } = renderEditable();
    await user.click(screen.getByRole('button', { name: 'Edit Budget' }));
    const dialog = screen.getByRole('dialog');
    const name = within(dialog).getByRole('textbox', { name: 'Field name' });
    await user.clear(name);
    await user.type(name, 'visits');
    const second = within(dialog).getByRole('textbox', { name: 'Choice 2' });
    await user.clear(second);
    await user.type(second, 'low');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('A field with this name already exists.')).toBeTruthy();
    expect(within(dialog).getByText('Each choice can appear only once.')).toBeTruthy();
    expect(onUpdate).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the server’s error (a choice still in use)', async () => {
    const user = userEvent.setup();
    renderEditable({ onUpdate: vi.fn().mockRejectedValue(new Error('Choice in use')) });
    await user.click(screen.getByRole('button', { name: 'Edit Budget' }));
    const dialog = screen.getByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Remove choice 1' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('moves fields up and down, with no Up on the first or Down on the last', async () => {
    const user = userEvent.setup();
    const { onMove } = renderEditable();
    expect(
      (screen.getByRole('button', { name: 'Move Budget up' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('button', { name: 'Move Birthday down' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Move Visits up' }));
    expect(onMove).toHaveBeenCalledWith('f-visits', 'up');
  });

  it('offers no editing to members who cannot manage fields', () => {
    renderEditable({ canManage: false });
    expect(screen.queryByRole('button', { name: /Edit|Move/ })).toBeNull();
  });
});
