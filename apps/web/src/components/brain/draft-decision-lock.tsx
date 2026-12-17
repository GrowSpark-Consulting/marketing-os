'use client';

import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';

/**
 * One AI-draft decision at a time across the whole Brain editor: a field's Accept or Reject, an
 * item's Accept or Reject, Accept all and Reject all all share this lock. Without it, Accept all
 * could send a field that a single Accept is already sending.
 *
 * `tryAcquire` reads a ref, so it holds even for two clicks in the same tick (before React
 * re-renders the disabled buttons); `busy` is state, so every button re-renders as disabled.
 * Client-side only: it makes no assumption about how the API handles a repeated request.
 */
export type DraftDecisionLock = {
  /** True while any draft decision is running. */
  busy: boolean;
  /** Takes the lock; false if another decision holds it. */
  tryAcquire: () => boolean;
  release: () => void;
};

/** Outside an editor (a field row or item list on its own) there is nothing to coordinate with. */
const NO_LOCK: DraftDecisionLock = {
  busy: false,
  tryAcquire: () => true,
  release: () => undefined,
};

const DraftDecisionLockContext = createContext<DraftDecisionLock>(NO_LOCK);

export function DraftDecisionLockProvider({ children }: { children: ReactNode }) {
  const held = useRef(false);
  const [busy, setBusy] = useState(false);
  const lock = useMemo<DraftDecisionLock>(
    () => ({
      busy,
      tryAcquire: () => {
        if (held.current) return false;
        held.current = true;
        setBusy(true);
        return true;
      },
      release: () => {
        held.current = false;
        setBusy(false);
      },
    }),
    [busy],
  );
  return <DraftDecisionLockContext value={lock}>{children}</DraftDecisionLockContext>;
}

export function useDraftDecisionLock(): DraftDecisionLock {
  return useContext(DraftDecisionLockContext);
}
