import type { ReactNode } from 'react';

/** A field's hint slot: the server's warning when there is one, else the hint. */
export function warningOr(warning: string | undefined, hint?: ReactNode): ReactNode {
  return warning === undefined ? hint : <span className="text-warning-fg">{warning}</span>;
}
