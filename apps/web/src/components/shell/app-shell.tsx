'use client';

import { useId, type ReactNode } from 'react';
import { cx } from '@/lib/cx';
import { MobileNav } from './mobile-nav';
import { SidebarContext, SidebarToggle, useSidebarCollapsed } from './sidebar';

export type AppShellProps = {
  /** Side navigation: a sidebar from the lg breakpoint, a Menu panel below it. */
  nav?: ReactNode;
  /** End of the top bar: business switcher, notifications, account menu. */
  topBarEnd?: ReactNode;
  children: ReactNode;
};

/**
 * Application frame: top bar, optional side navigation, scrollable main content. On desktop the
 * sidebar collapses to icons with the button at the start of the top bar.
 * Shared shell: changes go through Developer B's review (DEV-B plan, section 0, item 7).
 */
export function AppShell({ nav, topBarEnd, children }: AppShellProps) {
  const [collapsed, setCollapsed] = useSidebarCollapsed();
  const sidebarId = useId();
  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 font-semibold text-brand-fg shadow-flyout focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to main content
      </a>

      <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center justify-between gap-3 bg-surface px-4 shadow-bar sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          {nav && <MobileNav>{nav}</MobileNav>}
          {nav && (
            <SidebarToggle
              collapsed={collapsed}
              controls={sidebarId}
              onToggle={() => {
                setCollapsed(!collapsed);
              }}
            />
          )}
          <span className="truncate text-subtitle font-semibold text-fg">Marketing OS</span>
        </div>
        {topBarEnd && <div className="flex min-w-0 items-center gap-2">{topBarEnd}</div>}
      </header>

      <div className="flex flex-1">
        {nav && (
          <nav
            id={sidebarId}
            aria-label="Main"
            className={cx(
              'sticky top-12 hidden h-[calc(100dvh-3rem)] shrink-0 overflow-x-hidden overflow-y-auto bg-surface-subtle px-2 py-4 transition-[width] duration-200 motion-reduce:transition-none lg:block',
              // Collapsed: no scrollbar, so the icons keep the full rail width; it still scrolls.
              collapsed ? 'w-14 [scrollbar-width:none]' : 'w-64 [scrollbar-width:thin]',
            )}
          >
            <SidebarContext value={{ collapsed }}>{nav}</SidebarContext>
          </nav>
        )}
        <main id="main" tabIndex={-1} className="min-w-0 flex-1 focus-visible:outline-none">
          <div className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
