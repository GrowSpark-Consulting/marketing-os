'use client';

import type { MyBusiness } from '@marketing-os/contracts';
import Link from 'next/link';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { CheckIcon, ChevronDownIcon } from '@/components/ui/icons';
import { cx } from '@/lib/cx';
import { ROLE_LABELS } from '@/lib/format';

export type BusinessSwitcherProps = {
  businesses: readonly MyBusiness[];
  /** The business in the URL; undefined on pages outside a business (for example "no access"). */
  currentId?: string | undefined;
};

/**
 * Top-bar business switcher: a button that opens a list of links to each business the user
 * belongs to, plus "Create a business". Links (not a select) so the keyboard never navigates by
 * accident; Escape or a click outside closes it.
 */
export function BusinessSwitcher({ businesses, currentId }: BusinessSwitcherProps) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const current = businesses.find((b) => b.id === currentId);

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open]);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
  }

  return (
    <div ref={rootRef} className="relative min-w-0" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="flex h-8 max-w-56 min-w-0 items-center gap-1.5 rounded-md px-2 text-body font-semibold text-fg hover:bg-surface-hover active:bg-surface-pressed"
      >
        <span className="sr-only">Business: </span>
        <span className="truncate">{current?.name ?? 'Choose a business'}</span>
        <ChevronDownIcon className="text-fg-muted" />
      </button>

      <div
        id={listId}
        hidden={!open}
        className="absolute end-0 top-full z-50 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg bg-surface py-1 shadow-flyout"
      >
        {businesses.length > 0 && (
          <ul aria-label="Your businesses" className="max-h-80 overflow-y-auto">
            {businesses.map((business) => {
              const selected = business.id === currentId;
              return (
                <li key={business.id}>
                  <Link
                    href={`/b/${business.id}`}
                    aria-current={selected ? 'page' : undefined}
                    onClick={() => {
                      setOpen(false);
                    }}
                    className={cx(
                      'flex items-center gap-2 px-3 py-2 text-body hover:bg-surface-hover',
                      selected && 'font-semibold',
                    )}
                  >
                    <span className="grid size-4 place-items-center text-brand">
                      {selected && <CheckIcon />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{business.name}</span>
                    <span className="text-caption text-fg-muted">{ROLE_LABELS[business.role]}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
        <div className={cx(businesses.length > 0 && 'mt-1 border-t border-stroke pt-1')}>
          <Link
            href="/businesses/new"
            onClick={() => {
              setOpen(false);
            }}
            className="flex items-center gap-2 px-3 py-2 text-body text-brand-fg hover:bg-surface-hover"
          >
            <span className="grid size-4 place-items-center" aria-hidden="true">
              +
            </span>
            Create a business
          </Link>
        </div>
      </div>
    </div>
  );
}
