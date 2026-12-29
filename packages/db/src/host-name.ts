/**
 * The one form a web address is stored and looked up in (D38): lower case, no dot at the end, punycode (`xn--…`) for
 * letters outside a–z. Used by claims and by the host lookup, so the two can never disagree.
 */

const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
/** What may be typed: no scheme, path, port, user name, space or `%` escape. */
const TYPED = /^[^\s/\\?#@:%[\]]{1,253}$/;

/** The stored form of a domain or subdomain; null when it is not one (an IP address, `localhost`, a URL). */
export function normaliseDomain(value: string): string | null {
  const typed = value.trim().replace(/\.$/, '');
  if (!TYPED.test(typed)) return null;
  let host: string;
  try {
    host = new URL(`http://${typed}`).hostname.replace(/\.$/, '');
  } catch {
    return null;
  }
  const labels = host.split('.');
  const top = labels.at(-1) ?? '';
  // A last part of digits only is an IP address, also one written in an unusual way.
  if (host.length > 253 || labels.length < 2 || !labels.every((l) => LABEL.test(l))) return null;
  return /^\d+$/.test(top) ? null : host;
}

/** The same for a `Host` header, which may carry a port. */
export function normaliseHost(host: string): string | null {
  return normaliseDomain(host.trim().replace(/:\d{1,5}$/, ''));
}
