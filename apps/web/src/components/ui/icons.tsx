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

// ---- Navigation ------------------------------------------------------------------------------------

export function OverviewIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.25" y="2.25" width="4.5" height="4.5" rx="1" />
      <rect x="9.25" y="2.25" width="4.5" height="4.5" rx="1" />
      <rect x="2.25" y="9.25" width="4.5" height="4.5" rx="1" />
      <rect x="9.25" y="9.25" width="4.5" height="4.5" rx="1" />
    </Icon>
  );
}

export function TasksIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M5.5 8.1l1.75 1.75L10.6 6.4" />
    </Icon>
  );
}

export function ApprovalsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.25" />
      <path d="M4.5 6.5h3M4.5 9.5h2" />
      <path d="M9.5 8.25l1.1 1.1 2-2.1" />
    </Icon>
  );
}

export function ActivityIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.6 6.25A5.75 5.75 0 112.25 8" />
      <path d="M2.25 3.5v2.75H5" />
      <path d="M8 5v3l2 1.25" />
    </Icon>
  );
}

export function MegaphoneIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.25 6.5v3h2.5l5.5 3V3.5l-5.5 3z" />
      <path d="M4.75 9.5l.75 3.25h1.75" />
      <path d="M12.25 6.25a2.25 2.25 0 010 3.5" />
    </Icon>
  );
}

export function ContactsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.25" />
      <circle cx="8" cy="6.75" r="1.75" />
      <path d="M5 11.75c.4-1.4 1.6-2.25 3-2.25s2.6.85 3 2.25" />
    </Icon>
  );
}

export function GlobeIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="5.75" />
      <path d="M2.25 8h11.5" />
      <path d="M8 2.25c1.6 1.6 2.4 3.5 2.4 5.75S9.6 12.15 8 13.75C6.4 12.15 5.6 10.25 5.6 8S6.4 3.85 8 2.25z" />
    </Icon>
  );
}

export function DocumentIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M4 1.75h5.25L12 4.5v9.75H4z" />
      <path d="M9 1.75V4.75h3" />
      <path d="M6 8h4M6 10.75h4" />
    </Icon>
  );
}

export function CalendarIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.25" y="3.25" width="11.5" height="10.5" rx="1.25" />
      <path d="M2.25 6.5h11.5M5.25 1.75v3M10.75 1.75v3" />
    </Icon>
  );
}

export function ChatIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.25 3.75a1 1 0 011-1h9.5a1 1 0 011 1v6.5a1 1 0 01-1 1H6.5l-3 2.25v-2.25h-.25a1 1 0 01-1-1z" />
    </Icon>
  );
}

export function MailIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="1.75" y="3.25" width="12.5" height="9.5" rx="1.25" />
      <path d="M2.25 4l5.75 4.5L13.75 4" />
    </Icon>
  );
}

export function ImageIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <rect x="2.25" y="2.25" width="11.5" height="11.5" rx="1.25" />
      <circle cx="5.75" cy="5.75" r="1.25" />
      <path d="M2.5 11.75l3.5-3.5 2.5 2.5 1.75-1.75 3.5 3.5" />
    </Icon>
  );
}

export function SparkleIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.5 2.25l1.1 3.15 3.15 1.1-3.15 1.1L6.5 10.75 5.4 7.6 2.25 6.5l3.15-1.1z" />
      <path d="M11.75 9.25l.6 1.65 1.65.6-1.65.6-.6 1.65-.6-1.65-1.65-.6 1.65-.6z" />
    </Icon>
  );
}

export function LightbulbIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M5.75 10.75C4.4 9.9 3.5 8.45 3.5 6.75a4.5 4.5 0 019 0c0 1.7-.9 3.15-2.25 4v1.25h-4.5z" />
      <path d="M6.25 14.25h3.5" />
    </Icon>
  );
}

export function ChartIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M2.25 13.75h11.5" />
      <path d="M4.25 11.25v-3M8 11.25v-7M11.75 11.25v-5" />
    </Icon>
  );
}

export function LinkIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <path d="M6.75 9.25a2.75 2.75 0 003.9.1l2-2a2.75 2.75 0 00-3.9-3.9l-.75.75" />
      <path d="M9.25 6.75a2.75 2.75 0 00-3.9-.1l-2 2a2.75 2.75 0 003.9 3.9l.75-.75" />
    </Icon>
  );
}

export function SettingsIcon(props: IconProps) {
  return (
    <Icon {...props}>
      <circle cx="8" cy="8" r="2" />
      <path d="M8 1.75v1.5M8 12.75v1.5M14.25 8h-1.5M3.25 8h-1.5M12.4 3.6l-1.05 1.05M4.65 11.35L3.6 12.4M12.4 12.4l-1.05-1.05M4.65 4.65L3.6 3.6" />
      <circle cx="8" cy="8" r="4.25" />
    </Icon>
  );
}
