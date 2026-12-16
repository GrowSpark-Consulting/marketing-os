/**
 * Remembers that the user dismissed the 80% allowance warning, per business and billing period.
 *
 * A display preference only: it hides a banner in this browser and changes nothing on the server
 * (the API applies the allowance whatever is stored here). The period identity is the server's
 * `periodStart` exactly as sent; the web app never works out calendar months itself.
 *
 * Key: `mos:ai-allowance-warning-dismissed:v1:{businessId}:{periodStart}`, each part URI-encoded. A new business or a
 * new billing period has a new key, so the warning shows again. Without a business ID or a valid
 * period start there is no key: nothing is stored, so a dismissal can never become global.
 */

const PREFIX = 'mos:ai-allowance-warning-dismissed:v1';
const CHANGE_EVENT = 'mos:ai-allowance-dismissal-change';

export function warningDismissalKey(
  businessId: string | null | undefined,
  periodStart: string | null | undefined,
): string | null {
  const business = businessId?.trim();
  const period = periodStart?.trim();
  if (!business || !period) return null;
  // The identity must be a real timestamp from the server, not an arbitrary string.
  if (Number.isNaN(Date.parse(period))) return null;
  // Each part is encoded, so a ":" inside an ID can never make two pairs share a key.
  return `${PREFIX}:${encodeURIComponent(business)}:${encodeURIComponent(period)}`;
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    // Access itself can throw (storage disabled, some privacy modes).
    return null;
  }
}

/** True when this key was dismissed. Any storage error reads as "not dismissed". */
export function isWarningDismissed(key: string | null): boolean {
  if (key === null) return false;
  try {
    return storage()?.getItem(key) === '1';
  } catch {
    return false;
  }
}

/** Stores the dismissal. Returns false when it could not be stored (no key or storage error). */
export function rememberWarningDismissed(key: string | null): boolean {
  if (key === null) return false;
  try {
    const store = storage();
    if (!store) return false;
    store.setItem(key, '1');
    window.dispatchEvent(new Event(CHANGE_EVENT));
    return true;
  } catch {
    return false;
  }
}

/** Forgets a dismissal (used by the design demo to show the warning again). */
export function forgetWarningDismissed(key: string | null): void {
  if (key === null) return;
  try {
    storage()?.removeItem(key);
    window.dispatchEvent(new Event(CHANGE_EVENT));
  } catch {
    // Nothing stored, nothing to forget.
  }
}

/** For useSyncExternalStore: changes from this tab and from other tabs. */
export function subscribeToDismissals(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}
