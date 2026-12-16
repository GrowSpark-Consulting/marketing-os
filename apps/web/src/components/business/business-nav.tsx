'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useId } from 'react';
import { Badge } from '@/components/ui/badge';
import { MODULES } from '@/config/modules';
import { cx } from '@/lib/cx';

const itemClass =
  'flex min-h-8 items-center justify-between gap-2 rounded-md px-3 py-1.5 text-body text-fg';

function NavLink<T extends string>({
  href,
  label,
  exact = false,
}: {
  href: Route<T>;
  label: string;
  exact?: boolean;
}) {
  const pathname = usePathname();
  const active = exact ? pathname === href : pathname === href || pathname.startsWith(`${href}/`);
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className={cx(
        itemClass,
        active
          ? 'bg-brand-tint font-semibold text-brand-fg'
          : 'hover:bg-surface-hover active:bg-surface-pressed',
      )}
    >
      {label}
    </Link>
  );
}

function SoonItem({ label }: { label: string }) {
  return (
    <span className={cx(itemClass, 'text-fg-muted')}>
      <span className="min-w-0 truncate">{label}</span>
      <Badge>Soon</Badge>
    </span>
  );
}

function SectionTitle({ id, children }: { id: string; children: string }) {
  return (
    <h2 id={id} className="px-3 pt-4 pb-1 text-caption font-semibold text-fg-muted">
      {children}
    </h2>
  );
}

/**
 * Business navigation (Frontend Plan, day 3): home, the six modules (coming soon), Approvals and
 * Settings. Every link carries the business ID from the URL.
 */
export function BusinessNav({ businessId }: { businessId: string }) {
  const base = `/b/${businessId}` as const;
  // The navigation is rendered twice (sidebar and mobile menu), so heading IDs must be unique.
  const modulesId = useId();
  const settingsId = useId();
  return (
    <div className="flex flex-col gap-0.5">
      <NavLink href={base} label="Home" exact />

      <section aria-labelledby={modulesId}>
        <SectionTitle id={modulesId}>Modules</SectionTitle>
        <ul className="flex flex-col gap-0.5">
          {MODULES.map((module) => (
            <li key={module.id}>
              <SoonItem label={module.name} />
            </li>
          ))}
          <li>
            <SoonItem label="Approvals" />
          </li>
        </ul>
      </section>

      <section aria-labelledby={settingsId}>
        <SectionTitle id={settingsId}>Settings</SectionTitle>
        <ul className="flex flex-col gap-0.5">
          <li>
            <NavLink href={`${base}/settings`} label="Business" exact />
          </li>
          <li>
            <NavLink href={`${base}/settings/team`} label="Team" />
          </li>
        </ul>
      </section>
    </div>
  );
}
