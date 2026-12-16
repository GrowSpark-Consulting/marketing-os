import { type ReactNode } from 'react';
import { cx } from '@/lib/cx';

type IconProps = { className?: string | undefined };

/**
 * Small inline icons used by the base components (16×16 grid, stroke = currentColor).
 * Decorative only: the control that contains an icon provides the accessible name.
 */
function Icon({ className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={cx('size-4 shrink-0', className)}
    >
      {children}
    </svg>
  );
}

export function DismissIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 4l8 8M12 4l-8 8" />
    </Icon>
  );
}

export function ChevronDownIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 6l4 4 4-4" />
    </Icon>
  );
}

export function CheckIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M3.5 8.5l3 3 6-7" />
    </Icon>
  );
}

export function InfoIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 7.25v4" />
      <circle cx="8" cy="4.9" r="0.4" fill="currentColor" />
    </Icon>
  );
}

export function SuccessIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M5.25 8.25l1.9 1.9 3.6-3.9" />
    </Icon>
  );
}

export function WarningIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M8 2.25l6.25 11H1.75z" />
      <path d="M8 6.5v3" />
      <circle cx="8" cy="11.4" r="0.4" fill="currentColor" />
    </Icon>
  );
}

export function ErrorIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="6.5" />
      <path d="M8 4.75v4" />
      <circle cx="8" cy="11.1" r="0.4" fill="currentColor" />
    </Icon>
  );
}

export function MenuIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.5 4h11M2.5 8h11M2.5 12h11" />
    </Icon>
  );
}

export function PeopleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="6" cy="5.5" r="2.25" />
      <path d="M1.75 13.25c.4-2.3 2.1-3.75 4.25-3.75s3.85 1.45 4.25 3.75" />
      <path d="M10.5 3.4a2.25 2.25 0 010 4.2M12 9.8c1.2.5 2 1.7 2.25 3.45" />
    </Icon>
  );
}

export function InboxIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.25 9.25l1.6-5a1 1 0 01.95-.75h6.4a1 1 0 01.95.75l1.6 5v3a1 1 0 01-1 1h-9.5a1 1 0 01-1-1z" />
      <path d="M2.25 9.25h3l1 1.5h3.5l1-1.5h3" />
    </Icon>
  );
}
