'use client';

import type { Route } from 'next';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from '@/lib/cx';

const PAGES = [
  { label: 'Lead forms', path: '/ads/lead-forms' },
  { label: 'Leads', path: '/leads' },
] as const;

/** The pages of the Meta Ads module. */
export function AdsNav({ businessId }: { businessId: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Meta Ads" className="mb-4 border-b border-stroke">
      <ul className="flex gap-4 overflow-x-auto">
        {PAGES.map(({ label, path }) => {
          const href = `/b/${businessId}${path}`;
          const active = pathname === href || pathname.startsWith(`${href}/`);
          return (
            <li key={path}>
              <Link
                href={href as Route}
                aria-current={active ? 'page' : undefined}
                className={cx(
                  'block border-b-2 px-1 py-2 text-body whitespace-nowrap',
                  active
                    ? 'border-brand font-semibold text-fg'
                    : 'border-transparent text-fg-muted hover:text-fg',
                )}
              >
                {label}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
