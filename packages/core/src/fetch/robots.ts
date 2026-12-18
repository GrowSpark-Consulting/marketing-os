/**
 * robots.txt (RFC 9309), enough to respect a site's wishes: the group for our product token
 * (MarketingOSBot), else the `*` group; `allow` / `disallow` with `*` and `$`; the longest matching
 * rule wins, `allow` on a tie. Unknown lines are ignored. At most 500 KiB is read (RFC 9309 2.5).
 *
 * Availability (RFC 9309 2.3.1): a 4xx answer means no rules (everything allowed); a 5xx answer or a
 * network failure means everything is disallowed for now. The caller decides that from the fetch.
 */

export const ROBOTS_MAX_BYTES = 500 * 1024;

interface Rule {
  allow: boolean;
  pattern: string;
}

export interface RobotsRules {
  isAllowed(pathAndQuery: string): boolean;
}

export const ALLOW_ALL: RobotsRules = Object.freeze({ isAllowed: () => true });
export const DISALLOW_ALL: RobotsRules = Object.freeze({ isAllowed: () => false });

/** Percent-encoding normalised so `/a%2fb` and the rule `/a%2Fb` compare equal. */
function normalise(path: string): string {
  return path.replace(/%[0-9a-f]{2}/gi, (m) => m.toUpperCase());
}

function matches(pattern: string, path: string): boolean {
  const anchored = pattern.endsWith('$');
  const body = anchored ? pattern.slice(0, -1) : pattern;
  const source = body
    .split('*')
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');
  return new RegExp(`^${source}${anchored ? '$' : ''}`).test(path);
}

export function parseRobots(text: string, productToken: string): RobotsRules {
  const token = productToken.toLowerCase();
  const groups: { agents: string[]; rules: Rule[] }[] = [];
  let current: { agents: string[]; rules: Rule[] } | undefined;
  let lastWasAgent = false;

  for (const rawLine of text.slice(0, ROBOTS_MAX_BYTES).split(/\r\n|\r|\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (key === 'user-agent') {
      if (!lastWasAgent || current === undefined) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(value.toLowerCase());
      lastWasAgent = true;
    } else if (key === 'allow' || key === 'disallow') {
      lastWasAgent = false;
      // An empty disallow allows everything; it adds no rule.
      if (current === undefined || value === '') continue;
      current.rules.push({ allow: key === 'allow', pattern: normalise(value) });
    } else {
      lastWasAgent = false;
    }
  }

  const ours = groups.filter((g) => g.agents.some((a) => a !== '*' && token.startsWith(a)));
  const chosen = ours.length > 0 ? ours : groups.filter((g) => g.agents.includes('*'));
  const rules = chosen.flatMap((g) => g.rules);
  if (rules.length === 0) return ALLOW_ALL;

  return {
    isAllowed(pathAndQuery) {
      const path = normalise(pathAndQuery === '' ? '/' : pathAndQuery);
      // /robots.txt itself is always allowed (RFC 9309 2.2.2).
      if (path === '/robots.txt') return true;
      let best: Rule | undefined;
      for (const rule of rules) {
        if (!matches(rule.pattern, path)) continue;
        if (
          best === undefined ||
          rule.pattern.length > best.pattern.length ||
          (rule.pattern.length === best.pattern.length && rule.allow)
        ) {
          best = rule;
        }
      }
      return best === undefined || best.allow;
    },
  };
}
