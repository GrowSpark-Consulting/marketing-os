import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { TagSettings, type TagSettingsProps, type TagSummary } from './tag-settings';

const TAGS: TagSummary[] = [
  { id: 't1', name: 'Braces', contactCount: 3 },
  { id: 't2', name: 'VIP', contactCount: 1 },
];

function renderTags(props: Partial<TagSettingsProps> = {}) {
  const handlers = { onRename: vi.fn(), onDelete: vi.fn() };
  render(<TagSettings tags={TAGS} canManage maxLength={50} {...handlers} {...props} />);
  return handlers;
}

describe('TagSettings', () => {
  it('lists tags with how many contacts use each', () => {
    renderTags();
    expect(screen.getByRole('listitem', { name: 'Braces' }).textContent).toContain('3 contacts');
    expect(screen.getByRole('listitem', { name: 'VIP' }).textContent).toContain('1 contact');
  });

  it('renames a tag', async () => {
    const user = userEvent.setup();
    const { onRename } = renderTags();
    await user.click(screen.getByRole('button', { name: 'Rename Braces' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'New name' });
    await user.clear(input);
    await user.type(input, 'Orthodontics');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(onRename).toHaveBeenCalledWith('t1', 'Orthodontics');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('refuses an empty name or one another tag has', async () => {
    const user = userEvent.setup();
    const { onRename } = renderTags();
    await user.click(screen.getByRole('button', { name: 'Rename Braces' }));
    const dialog = screen.getByRole('dialog');
    const input = within(dialog).getByRole('textbox', { name: 'New name' });
    await user.clear(input);
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Enter a name.')).toBeTruthy();
    await user.type(input, 'vip');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('A tag with this name already exists.')).toBeTruthy();
    expect(onRename).not.toHaveBeenCalled();
  });

  it('keeps the dialog open with the server’s error', async () => {
    const user = userEvent.setup();
    renderTags({ onRename: vi.fn().mockRejectedValue(new Error('Name taken')) });
    await user.click(screen.getByRole('button', { name: 'Rename VIP' }));
    const dialog = screen.getByRole('dialog');
    await user.type(within(dialog).getByRole('textbox', { name: 'New name' }), ' gold');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByRole('alert')).toBeTruthy();
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('deletes a tag after a confirmation that says how many contacts lose it', async () => {
    const user = userEvent.setup();
    const { onDelete } = renderTags();
    await user.click(screen.getByRole('button', { name: 'Delete Braces' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('It is removed from 3 contacts.');
    expect(onDelete).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Delete tag' }));
    expect(onDelete).toHaveBeenCalledWith('t1');
  });

  it('shows the list only to members who cannot manage tags', () => {
    renderTags({ canManage: false });
    expect(screen.getByText('Braces')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Rename|Delete/ })).toBeNull();
  });

  it('has an empty state and Load more', async () => {
    const user = userEvent.setup();
    const onLoadMore = vi.fn();
    const { unmount } = render(
      <TagSettings
        tags={TAGS}
        canManage
        maxLength={50}
        onRename={vi.fn()}
        onDelete={vi.fn()}
        hasMore
        onLoadMore={onLoadMore}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(onLoadMore).toHaveBeenCalled();
    unmount();
    renderTags({ tags: [] });
    expect(screen.getByText(/No tags yet/)).toBeTruthy();
  });
});
