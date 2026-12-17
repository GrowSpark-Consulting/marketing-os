'use client';

import { useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cx } from '@/lib/cx';

export type AiDraftBadgeProps = {
  /** Generated draft text. Parent preserves the original content until `onAccept` is called. */
  draftText: string;
  onAccept: () => void;
  onReject: () => void;
  label?: string;
  acceptLabel?: string;
  rejectLabel?: string;
  /** Disables Accept/Reject while the parent applies or discards the draft. */
  busy?: boolean | undefined;
  /**
   * Shows the draft without Accept/Reject (a member who cannot edit drafts). Hiding the buttons is
   * not the security check; the API checks the role (CLAUDE.md rule 11).
   */
  readOnly?: boolean | undefined;
  className?: string | undefined;
};

/**
 * Marks AI-generated draft content and lets the user Accept (apply) or Reject (discard) it.
 * Original field content stays untouched in the parent until the user explicitly accepts.
 */
export function AiDraftBadge({
  draftText,
  onAccept,
  onReject,
  label = 'AI draft',
  acceptLabel = 'Accept',
  rejectLabel = 'Reject',
  busy = false,
  readOnly = false,
  className,
}: AiDraftBadgeProps) {
  const regionLabelId = useId();

  return (
    <div
      role="region"
      aria-labelledby={regionLabelId}
      className={cx(
        'flex min-w-0 flex-col gap-2.5 rounded-md border border-brand/30 bg-brand-tint/60 p-3',
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Badge id={regionLabelId} tone="brand">
          {label}
        </Badge>
        {!readOnly && (
          <div className="flex items-center gap-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={onAccept}>
              {acceptLabel}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={onReject}>
              {rejectLabel}
            </Button>
          </div>
        )}
      </div>

      <p className="text-body whitespace-pre-wrap break-words text-fg">{draftText}</p>
    </div>
  );
}
