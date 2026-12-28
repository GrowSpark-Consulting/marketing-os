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
import { useSidebar } from '@/components/shell/sidebar';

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

function itemClass(collapsed: boolean): string {
  return cx(
    'relative flex min-h-9 items-center rounded-md py-1.5 text-body transition-colors',
    collapsed ? 'justify-center px-0' : 'gap-3 px-3',
  );
}

function ItemContent({ item, active }: { item: NavItem; active: boolean }) {
  const { collapsed } = useSidebar();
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
      {/* Collapsed: icon only; the label stays for screen readers. */}
      <span className={collapsed ? 'sr-only' : 'min-w-0 flex-1 truncate'}>{item.label}</span>
    </>
  );
}

function NavLink<T extends string>({
  base,
  href,
  item,
}: {
  base: string;
  href: Route<T>;
  item: NavItem;
}) {
  const pathname = usePathname();
  const { collapsed } = useSidebar();
  const isAt = (path: string) => pathname === path || pathname.startsWith(`${path}/`);
  const active = item.exact
    ? pathname === href
    : isAt(href) || (item.alsoActive ?? []).some((path) => isAt(`${base}${path}`));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      title={collapsed ? item.label : undefined}
      className={cx(
        itemClass(collapsed),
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
  const { collapsed } = useSidebar();
  return (
    <span
      className={cx(itemClass(collapsed), 'text-fg-disabled')}
      aria-disabled="true"
      title={collapsed ? `${item.label} (soon)` : undefined}
    >
      <ItemContent item={item} active={false} />
      <span className={collapsed ? 'sr-only' : 'shrink-0 text-caption'}>Soon</span>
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
  const { collapsed } = useSidebar();
  return (
    <div className="flex flex-col gap-4">
      {NAVIGATION.map((group) => {
        const headingId = `${idPrefix}-${group.label}`;
        return (
          <section
            key={group.label}
            aria-labelledby={headingId}
            // Collapsed: a thin rule between groups stands in for the headings.
            className={
              collapsed ? 'border-t border-stroke pt-4 first:border-t-0 first:pt-0' : undefined
            }
          >
            <h2
              id={headingId}
              className={
                collapsed
                  ? 'sr-only'
                  : 'px-3 pb-1.5 text-caption font-semibold tracking-wider text-fg-muted uppercase'
              }
            >
              {group.label}
            </h2>
            <ul className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <li key={item.label}>
                  {item.path === undefined ? (
                    <SoonItem item={item} />
                  ) : (
                    <NavLink base={base} href={`${base}${item.path}`} item={item} />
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
