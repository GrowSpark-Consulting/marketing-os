import { render, screen } from '@testing-library/react';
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
