'use client';

import {
  type MouseEvent,
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useId,
  useRef,
} from 'react';
import { cx } from '@/lib/cx';
import { DismissIcon } from './icons';

export type ModalSize = 'sm' | 'md' | 'lg';

export type ModalProps = {
  /** Controlled: the parent owns whether the dialog is open. */
  open: boolean;
  /** Called with false on Escape, the close button, or a click on the backdrop. */
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  /** Body. Rendered only while open, so form state resets each time. */
  children?: ReactNode;
  /** Buttons, end-aligned. Put the primary action last. */
  footer?: ReactNode;
  size?: ModalSize;
  /** Set false for dialogs that must not close by accident (e.g. unsaved work). */
  closeOnBackdropClick?: boolean;
};

const sizes: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
};

/**
 * Modal dialog on the native <dialog> element, opened with showModal():
 * - the rest of the page is inert, so focus stays inside the dialog;
 * - Escape closes it (through onOpenChange, so the parent state stays the source of truth);
 * - focus moves to the element marked data-autofocus, else the first focusable element,
 *   and returns to the element that opened the dialog when it closes.
 */
export function Modal({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = 'md',
  closeOnBackdropClick = true,
}: ModalProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descriptionId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      returnFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      dialog.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    // Escape: let the parent decide, instead of the browser closing the dialog behind its back.
    event.preventDefault();
    onOpenChange(false);
  }

  function handleClose() {
    // Fires after every close, including ones the browser forces (e.g. a repeated Escape).
    if (open) onOpenChange(false);
    const target = returnFocusRef.current;
    returnFocusRef.current = null;
    if (target?.isConnected) target.focus();
  }

  function handleClick(event: MouseEvent<HTMLDialogElement>) {
    // The content fills the dialog, so a click whose target is the dialog itself hit the backdrop.
    if (closeOnBackdropClick && event.target === event.currentTarget) onOpenChange(false);
  }

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      aria-describedby={description ? descriptionId : undefined}
      onCancel={handleCancel}
      onClose={handleClose}
      onClick={handleClick}
      // Figma plugin dialog spec: color/scrim at 40%, radius 8, padding 24, gap 16, surface,
      // shadow 0 8 32 rgba(0,0,0,.24).
      className={cx(
        'm-auto w-[calc(100%-2rem)] rounded-xl bg-surface p-0 text-fg shadow-dialog',
        'backdrop:bg-black/40 focus-visible:outline-none',
        sizes[size],
      )}
    >
      {open && (
        <div className="flex max-h-[calc(100dvh-2rem)] flex-col gap-4 p-6">
          <header className="flex items-start gap-3">
            <div className="min-w-0 flex-1">
              <h2 id={titleId} className="text-title-3 font-semibold text-fg">
                {title}
              </h2>
              {description && (
                <p id={descriptionId} className="mt-1 text-body text-fg-subtle">
                  {description}
                </p>
              )}
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={() => {
                onOpenChange(false);
              }}
              className="-me-2 -mt-1 grid size-8 shrink-0 place-items-center rounded-md text-fg-muted hover:bg-surface-hover hover:text-fg active:bg-surface-pressed"
            >
              <DismissIcon />
            </button>
          </header>
          {children !== undefined && <div className="min-h-0 overflow-y-auto">{children}</div>}
          {footer && <footer className="flex flex-wrap justify-end gap-2">{footer}</footer>}
        </div>
      )}
    </dialog>
  );
}
