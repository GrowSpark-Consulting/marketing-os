import { type ComponentPropsWithRef, type ReactNode } from 'react';
import { cx } from '@/lib/cx';

export type SkeletonProps = ComponentPropsWithRef<'div'>;

/**
 * Placeholder block shown while content loads. Size it with className (h-4 w-32, size-10
 * rounded-full …). Hidden from assistive technology: wrap skeletons in a SkeletonGroup.
 */
export function Skeleton({ className, ...props }: SkeletonProps) {
  return (
    <div
      aria-hidden="true"
      className={cx('rounded-md bg-placeholder motion-safe:animate-pulse', className)}
      {...props}
    />
  );
}

export type SkeletonTextProps = {
  /** Number of lines; the last one is shorter, like a paragraph. */
  lines?: number;
  className?: string | undefined;
};

export function SkeletonText({ lines = 3, className }: SkeletonTextProps) {
  return (
    <div aria-hidden="true" className={cx('flex flex-col gap-2', className)}>
      {Array.from({ length: lines }, (_, index) => (
        <Skeleton key={index} className={cx('h-3', index === lines - 1 ? 'w-3/5' : 'w-full')} />
      ))}
    </div>
  );
}

export type SkeletonGroupProps = {
  /** Announced to screen readers instead of the visual placeholders. */
  label?: string;
  className?: string | undefined;
  children: ReactNode;
};

/** Loading region: one polite "Loading…" announcement for all the skeletons inside. */
export function SkeletonGroup({ label = 'Loading…', className, children }: SkeletonGroupProps) {
  return (
    <div role="status" aria-busy="true" className={className}>
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}
