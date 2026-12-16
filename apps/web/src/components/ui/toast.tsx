'use client';

import {
  type ReactNode,
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cx } from '@/lib/cx';
import { DismissIcon, ErrorIcon, InfoIcon, SuccessIcon, WarningIcon } from './icons';

export type ToastVariant = 'info' | 'success' | 'warning' | 'danger';

export type ToastOptions = {
  title: string;
  description?: string;
  variant?: ToastVariant;
  /**
   * Milliseconds before it closes by itself; null keeps it until dismissed.
   * Default: 5000, except danger, which stays until dismissed so errors are never missed.
   */
  duration?: number | null;
};

export type ToastApi = {
  /** Shows a toast and returns its id. */
  show: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
};

type ToastItem = {
  id: string;
  title: string;
  description: string | undefined;
  variant: ToastVariant;
  duration: number | null;
};

/** At most this many toasts are visible; the oldest goes first. */
const MAX_VISIBLE = 3;
const DEFAULT_DURATION = 5000;

const ToastContext = createContext<ToastApi | null>(null);

/** Toast API for client components inside <ToastProvider> (mounted in the root layout). */
export function useToast(): ToastApi {
  const api = use(ToastContext);
  if (!api) throw new Error('useToast must be used inside <ToastProvider>.');
  return api;
}

/**
 * Holds the toast queue and renders the notification region once for the whole app.
 * The list is a persistent polite live region, so screen readers announce each new toast.
 * Note: while a modal dialog is open the rest of the page is inert, so toasts shown then are
 * visible behind the backdrop but can only be dismissed after the dialog closes.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const nextId = useRef(0);

  const dismiss = useCallback((id: string) => {
    setToasts((current) => current.filter((toast) => toast.id !== id));
  }, []);

  const show = useCallback((options: ToastOptions) => {
    nextId.current += 1;
    const variant = options.variant ?? 'info';
    const toast: ToastItem = {
      id: `toast-${nextId.current}`,
      title: options.title,
      description: options.description,
      variant,
      duration:
        options.duration !== undefined
          ? options.duration
          : variant === 'danger'
            ? null
            : DEFAULT_DURATION,
    };
    setToasts((current) => [...current, toast].slice(-MAX_VISIBLE));
    return toast.id;
  }, []);

  const api = useMemo<ToastApi>(() => ({ show, dismiss }), [show, dismiss]);

  return (
    <ToastContext value={api}>
      {children}
      <section
        aria-label="Notifications"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-50 flex justify-center p-4 sm:justify-end"
      >
        <ol aria-live="polite" className="flex w-full max-w-sm flex-col gap-2">
          {toasts.map((toast) => (
            <Toast key={toast.id} toast={toast} onDismiss={dismiss} />
          ))}
        </ol>
      </section>
    </ToastContext>
  );
}

// Figma "Toast" (Intent = Success, Error, Info) on color/dark with white 14px text; plugin spec:
// padding 12×16, radius 6, gap 10, success icon #6CCB5F. Icon colours for the other intents are
// not in the plugin; the status colours used here are at least 3:1 on color/dark. Warning is an
// extra intent (Figma has it on MessageBar, not Toast).
const variantStyles: Record<ToastVariant, { icon: ReactNode; iconClass: string; label: string }> = {
  info: { icon: <InfoIcon />, iconClass: 'text-brand', label: 'Information' },
  success: { icon: <SuccessIcon />, iconClass: 'text-success-on-dark', label: 'Success' },
  warning: { icon: <WarningIcon />, iconClass: 'text-warning', label: 'Warning' },
  danger: { icon: <ErrorIcon />, iconClass: 'text-danger', label: 'Error' },
};

function Toast({ toast, onDismiss }: { toast: ToastItem; onDismiss: (id: string) => void }) {
  // Pause the timer while the pointer or keyboard focus is on the toast (WCAG 2.2.1).
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const paused = hovered || focused;
  const { id, duration } = toast;

  useEffect(() => {
    if (duration === null || paused) return;
    const timer = window.setTimeout(() => {
      onDismiss(id);
    }, duration);
    return () => {
      window.clearTimeout(timer);
    };
  }, [id, duration, paused, onDismiss]);

  const style = variantStyles[toast.variant];

  return (
    <li
      onMouseEnter={() => {
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}
      onFocus={() => {
        setFocused(true);
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
      className="pointer-events-auto flex items-start gap-2.5 rounded-lg bg-dark px-4 py-3 text-white shadow-flyout"
    >
      <span className={cx('mt-0.5', style.iconClass)}>{style.icon}</span>
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold">
          <span className="sr-only">{style.label}: </span>
          {toast.title}
        </p>
        {toast.description && <p className="mt-0.5 text-body text-white/80">{toast.description}</p>}
      </div>
      <button
        type="button"
        aria-label={`Dismiss notification: ${toast.title}`}
        onClick={() => {
          onDismiss(id);
        }}
        className="-my-1 -me-2 grid size-7 shrink-0 place-items-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
      >
        <DismissIcon />
      </button>
    </li>
  );
}
