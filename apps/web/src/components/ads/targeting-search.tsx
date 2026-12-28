'use client';

import { CAMPAIGN_DRAFT_LIMITS } from '@marketing-os/contracts';
import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { TextField } from '@/components/ui/text-field';
import { cx } from '@/lib/cx';
import { describeError } from '@/lib/api/errors';

/** The API allows 60 searches a minute per user: wait until the person stops typing. */
const WAIT_MS = 300;

export type SearchOption<T> = { id: string; label: string; details: string; value: T };

type Results<T> =
  | { q: string; status: 'ready'; options: readonly SearchOption<T>[] }
  | { q: string; status: 'error'; message: string };

export type TargetingSearchProps<T> = {
  label: string;
  hint?: string;
  error?: string | undefined;
  placeholder?: string;
  disabled?: boolean;
  search: (q: string, signal: AbortSignal) => Promise<readonly SearchOption<T>[]>;
  onPick: (value: T) => void;
};

/** Search as you type in Facebook's own list, then pick (a combobox with a list of results). */
export function TargetingSearch<T>({
  label,
  hint,
  error,
  placeholder,
  disabled,
  search,
  onPick,
}: TargetingSearchProps<T>) {
  const listId = useId();
  const [text, setText] = useState('');
  const [results, setResults] = useState<Results<T> | null>(null);
  const [active, setActive] = useState(0);
  const [open, setOpen] = useState(false);
  const searchRef = useRef(search);
  useEffect(() => {
    searchRef.current = search;
  });

  const q = text.trim();
  const long = q.length >= CAMPAIGN_DRAFT_LIMITS.searchMin;
  useEffect(() => {
    if (!long) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      searchRef.current(q, controller.signal).then(
        (options) => {
          if (controller.signal.aborted) return;
          setResults({ q, status: 'ready', options });
          setActive(0);
        },
        (failure: unknown) => {
          if (controller.signal.aborted) return;
          setResults({ q, status: 'error', message: describeError(failure) });
        },
      );
    }, WAIT_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [q, long]);

  const current = results?.q === q ? results : null;
  const options = current?.status === 'ready' ? current.options : [];
  const showing = open && long;

  const pick = (option: SearchOption<T>) => {
    onPick(option.value);
    setText('');
    setOpen(false);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape' && showing) {
      event.preventDefault();
      setOpen(false);
      return;
    }
    if (event.key === 'Enter') {
      // Never submits the step.
      event.preventDefault();
      const option = options[active];
      if (showing && option !== undefined) pick(option);
      return;
    }
    const by = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (by === 0 || options.length === 0) return;
    event.preventDefault();
    setOpen(true);
    setActive((index) => (index + by + options.length) % options.length);
  };

  return (
    <div
      className="relative"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <TextField
        label={label}
        hint={hint}
        error={error}
        placeholder={placeholder}
        disabled={disabled}
        value={text}
        maxLength={CAMPAIGN_DRAFT_LIMITS.searchMax}
        autoComplete="off"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={showing && options.length > 0}
        aria-controls={listId}
        aria-activedescendant={
          showing && options.length > 0 ? `${listId}-${String(active)}` : undefined
        }
        onFocus={() => {
          setOpen(true);
        }}
        onChange={(event) => {
          setText(event.target.value);
          setOpen(true);
        }}
        onKeyDown={onKeyDown}
      />
      {showing && (
        <div className="absolute inset-x-0 top-15 z-10 max-h-72 overflow-y-auto rounded-md border border-stroke-strong bg-surface shadow-lg">
          <p role="status" className={cx('px-3 py-2 text-body', options.length > 0 && 'sr-only')}>
            {current === null
              ? 'Searching…'
              : current.status === 'error'
                ? current.message
                : options.length === 0
                  ? `Facebook found nothing for “${q}”.`
                  : `${String(options.length)} results`}
          </p>
          <ul id={listId} role="listbox" aria-label={label}>
            {options.map((option, index) => (
              <li
                key={option.id}
                id={`${listId}-${String(index)}`}
                role="option"
                aria-selected={index === active}
                className={cx(
                  'cursor-pointer px-3 py-2 text-body text-fg',
                  index === active && 'bg-surface-hover',
                )}
                onMouseEnter={() => {
                  setActive(index);
                }}
                // Before the field loses focus, which would close the list.
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(option);
                }}
              >
                {option.label}
                <span className="block text-caption text-fg-subtle">{option.details}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
