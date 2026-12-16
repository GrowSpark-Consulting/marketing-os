'use client';

import { type MouseEvent, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { CheckIcon, DismissIcon } from './icons';

export type ChipProps = {
  label: string;
  /** Selectable chip: pass both. Renders a toggle button with aria-pressed. */
  selected?: boolean | undefined;
  onSelectedChange?: ((selected: boolean) => void) | undefined;
  /** Removable chip: adds a "Remove {label}" button. */
  onRemove?: (() => void) | undefined;
  disabled?: boolean | undefined;
  className?: string | undefined;
};

/**
 * Compact label for filters and tags. Selectable, removable, both, or neither (static).
 * Controlled: the parent owns the selected state and the list of chips.
 */
export function Chip({
  label,
  selected = false,
  onSelectedChange,
  onRemove,
  disabled,
  className,
}: ChipProps) {
  const selectable = onSelectedChange !== undefined;

  function handleRemove(event: MouseEvent<HTMLButtonElement>) {
    // Removing the chip removes the focused button, so move focus to a neighbour's remove
    // button, or to the group, instead of losing it to <body>.
    const button = event.currentTarget;
    const group = button.closest<HTMLElement>('[data-chip-group]');
    const buttons = group
      ? Array.from(group.querySelectorAll<HTMLButtonElement>('button[data-chip-remove]'))
      : [];
    const index = buttons.indexOf(button);
    const next = buttons[index + 1] ?? buttons[index - 1];
    onRemove?.();
    requestAnimationFrame(() => {
      (next?.isConnected ? next : group)?.focus();
    });
  }

  return (
    <span
      className={cx(
        // Figma plugin tag spec: padding 4×10, pill, 13px; selected = primaryLight, primary edge, medium.
        'inline-flex h-6.5 max-w-full items-center rounded-full border text-small',
        disabled
          ? 'border-stroke bg-surface-subtle text-fg-disabled'
          : selected
            ? 'border-brand bg-brand-tint font-semibold text-brand-fg'
            : 'border-stroke-strong bg-surface text-fg',
        className,
      )}
    >
      {selectable ? (
        <button
          type="button"
          aria-pressed={selected}
          disabled={disabled}
          onClick={() => {
            onSelectedChange(!selected);
          }}
          className={cx(
            'inline-flex h-full min-w-0 items-center gap-1 rounded-full ps-2.5 disabled:cursor-not-allowed',
            onRemove ? 'pe-1' : 'pe-2.5',
            !disabled && !selected && 'hover:bg-surface-hover',
          )}
        >
          {selected && <CheckIcon className="size-3.5" />}
          <ChipText>{label}</ChipText>
        </button>
      ) : (
        <span className={cx('min-w-0 ps-2.5', onRemove ? 'pe-1' : 'pe-2.5')}>
          <ChipText>{label}</ChipText>
        </span>
      )}
      {onRemove && (
        <button
          type="button"
          data-chip-remove=""
          aria-label={`Remove ${label}`}
          disabled={disabled}
          onClick={handleRemove}
          className="me-1 grid size-5 shrink-0 place-items-center rounded-full hover:bg-surface-pressed disabled:cursor-not-allowed disabled:hover:bg-transparent"
        >
          <DismissIcon className="size-3" />
        </button>
      )}
    </span>
  );
}

function ChipText({ children }: { children: ReactNode }) {
  return <span className="block truncate">{children}</span>;
}

export type ChipGroupProps = {
  /** Accessible name of the group, e.g. "Filter by channel". */
  label: string;
  className?: string | undefined;
  children: ReactNode;
};

/** Wraps related chips; receives focus when its last removable chip is removed. */
export function ChipGroup({ label, className, children }: ChipGroupProps) {
  return (
    <div
      role="group"
      aria-label={label}
      data-chip-group=""
      tabIndex={-1}
      className={cx('flex flex-wrap gap-2 focus-visible:outline-none', className)}
    >
      {children}
    </div>
  );
}
