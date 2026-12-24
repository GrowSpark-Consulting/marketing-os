import { type ComponentPropsWithRef, type ReactNode, useId } from 'react';
import { cx } from '@/lib/cx';

export type TableProps = Omit<ComponentPropsWithRef<'table'>, 'children'> & {
  /** Accessible name of the table; also names the scroll region. */
  caption: ReactNode;
  /** Keep the caption for screen readers only (when a card header already shows it). */
  hideCaption?: boolean | undefined;
  children: ReactNode;
};

/**
 * Data table (Figma plugin spec: radius 6, color/border edge, color/subtle header row, divider
 * between rows, cells 10–11 × 12, 13px semibold header text). On narrow screens the table scrolls sideways inside its own focusable region,
 * so the page itself never overflows and keyboard users can scroll it too.
 */
export function Table({ caption, hideCaption = false, className, children, ...props }: TableProps) {
  const captionId = useId();
  return (
    <div
      role="region"
      aria-labelledby={captionId}
      tabIndex={0}
      className="relative w-full overflow-x-auto rounded-lg border border-stroke-strong bg-surface focus-visible:outline-offset-0"
    >
      <table className={cx('w-full border-collapse text-start text-body', className)} {...props}>
        <caption
          id={captionId}
          className={cx(
            hideCaption
              ? 'sr-only'
              : 'px-3 pt-3 pb-2 text-start text-subtitle font-semibold text-fg',
          )}
        >
          {caption}
        </caption>
        {children}
      </table>
    </div>
  );
}

export function TableHeader({ className, ...props }: ComponentPropsWithRef<'thead'>) {
  return <thead className={cx('bg-surface-subtle', className)} {...props} />;
}

export function TableBody(props: ComponentPropsWithRef<'tbody'>) {
  return <tbody {...props} />;
}

export function TableRow({ className, ...props }: ComponentPropsWithRef<'tr'>) {
  return (
    <tr
      className={cx(
        'border-b border-stroke last:border-b-0 [tbody>&]:hover:bg-surface-hover',
        className,
      )}
      {...props}
    />
  );
}

type Align = 'start' | 'end';

const alignClass: Record<Align, string> = {
  start: 'text-start',
  // Numbers and money: end-aligned with equal-width digits so columns line up.
  end: 'text-end tabular-nums',
};

// The native align attribute is obsolete in HTML; this align prop replaces it.
export type TableHeadProps = Omit<ComponentPropsWithRef<'th'>, 'align'> & { align?: Align };

/** Column header cell (scope="col" by default). */
export function TableHead({ align = 'start', scope = 'col', className, ...props }: TableHeadProps) {
  return (
    <th
      scope={scope}
      className={cx(
        'px-3 py-2.5 text-small font-semibold whitespace-nowrap text-fg-muted',
        alignClass[align],
        className,
      )}
      {...props}
    />
  );
}

export type TableCellProps = Omit<ComponentPropsWithRef<'td'>, 'align'> & { align?: Align };

export function TableCell({ align = 'start', className, ...props }: TableCellProps) {
  return (
    <td
      className={cx('px-3 py-2.75 align-middle text-fg', alignClass[align], className)}
      {...props}
    />
  );
}

export type TableEmptyRowProps = {
  /** Number of columns, so the message spans the whole table. */
  colSpan: number;
  /** Usually an <EmptyState />. */
  children: ReactNode;
};

/** A single full-width row for "no results"; keeps the headers visible for context. */
export function TableEmptyRow({ colSpan, children }: TableEmptyRowProps) {
  return (
    <tr>
      <td colSpan={colSpan}>{children}</td>
    </tr>
  );
}
