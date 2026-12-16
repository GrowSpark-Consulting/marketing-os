'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId, type ComponentType } from 'react';
import {
  ActivityIcon,
  ApprovalsIcon,
  CalendarIcon,
  ChartIcon,
  ChatIcon,
  ContactsIcon,
  DocumentIcon,
  GlobeIcon,
  ImageIcon,
  LightbulbIcon,
  LinkIcon,
  MailIcon,
  MegaphoneIcon,
  OverviewIcon,
  PeopleIcon,
  SettingsIcon,
  SparkleIcon,
  TasksIcon,
} from '@/components/ui/icons';
import { NAVIGATION, type NavIcon, type NavItem } from '@/config/navigation';
import { cx } from '@/lib/cx';

const ICONS: Record<NavIcon, ComponentType<{ className?: string | undefined }>> = {
  overview: OverviewIcon,
  tasks: TasksIcon,
  approvals: ApprovalsIcon,
  activity: ActivityIcon,
  megaphone: MegaphoneIcon,
  contacts: ContactsIcon,
  globe: GlobeIcon,
  document: DocumentIcon,
  calendar: CalendarIcon,
  chat: ChatIcon,
  mail: MailIcon,
  image: ImageIcon,
  sparkle: SparkleIcon,
  lightbulb: LightbulbIcon,
  chart: ChartIcon,
  people: PeopleIcon,
  link: LinkIcon,
  settings: SettingsIcon,
};

const itemClass =
  'relative flex min-h-9 items-center gap-3 rounded-md px-3 py-1.5 text-body transition-colors';

function ItemContent({ item, active }: { item: NavItem; active: boolean }) {
  const ItemIcon = ICONS[item.icon];
  return (
    <>
      {/* Active marker: a bar on the start edge, as in the navigation design. */}
      {active && (
        <span
          aria-hidden="true"
          className="absolute inset-y-1.5 left-0 w-0.75 rounded-full bg-brand"
        />
      )}
      <ItemIcon className={active ? 'text-brand-fg' : undefined} />
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
    </>
  );
}

function NavLink<T extends string>({ href, item }: { href: Route<T>; item: NavItem }) {
  const pathname = usePathname();
  const active = item.exact
    ? pathname === href
    : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        itemClass,
        active
          ? 'bg-brand-tint font-semibold text-brand-fg'
          : 'text-fg hover:bg-surface-hover active:bg-surface-pressed',
      )}
    >
      <ItemContent item={item} active={active} />
    </Link>
  );
}

/** An item whose screen is not built yet: visible, not a link. */
function SoonItem({ item }: { item: NavItem }) {
  return (
    <span className={cx(itemClass, 'text-fg-disabled')} aria-disabled="true">
      <ItemContent item={item} active={false} />
      <span className="shrink-0 text-caption">Soon</span>
    </span>
  );
}

/**
 * Business navigation: Workspace, Marketing, Intelligence and Administration groups
 * (config/navigation.ts). Every link carries the business ID from the URL.
 */
export function BusinessNav({ businessId }: { businessId: string }) {
  const base = `/b/${businessId}` as const;
  // The navigation is rendered twice (sidebar and mobile menu), so heading IDs must be unique.
  const idPrefix = useId();
  return (
    <div className="flex flex-col gap-4">
      {NAVIGATION.map((group) => {
        const headingId = `${idPrefix}-${group.label}`;
        return (
          <section key={group.label} aria-labelledby={headingId}>
            <h2
              id={headingId}
              className="px-3 pb-1.5 text-caption font-semibold tracking-wider text-fg-muted uppercase"
            >
              {group.label}
            </h2>
            <ul className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <li key={item.label}>
                  {item.path === undefined ? (
                    <SoonItem item={item} />
                  ) : (
                    <NavLink href={`${base}${item.path}`} item={item} />
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
