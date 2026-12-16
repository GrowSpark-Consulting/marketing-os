'use client';

import {
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { DismissIcon, MenuIcon } from '@/components/ui/icons';

/**
 * The side navigation for screens below the lg breakpoint: a Menu button that opens the same
 * navigation as a panel under the top bar. Escape or choosing a link closes it.
 */
export function MobileNav({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);

  function close(returnFocus: boolean) {
    setOpen(false);
    if (returnFocus) buttonRef.current?.focus();
  }

  function onPanelClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest('a')) close(false);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && open) {
      event.stopPropagation();
      close(true);
    }
  }

  return (
    <div className="lg:hidden" onKeyDown={onKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => {
          setOpen((value) => !value);
        }}
        className="-ms-2 grid size-8 place-items-center rounded-md text-fg hover:bg-surface-hover active:bg-surface-pressed"
      >
        {open ? <DismissIcon /> : <MenuIcon />}
        <span className="sr-only">{open ? 'Close menu' : 'Open menu'}</span>
      </button>
      <div
        id={panelId}
        hidden={!open}
        onClick={onPanelClick}
        className="absolute inset-x-0 top-12 max-h-[calc(100dvh-3rem)] overflow-y-auto bg-surface-subtle px-2 py-3 shadow-flyout"
      >
        <nav aria-label="Main">{children}</nav>
      </div>
    </div>
  );
}
