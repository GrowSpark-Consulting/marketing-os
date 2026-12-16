import { type ReactNode } from 'react';
import { MobileNav } from './mobile-nav';

export type AppShellProps = {
  /** Side navigation: a sidebar from the lg breakpoint, a Menu panel below it. */
  nav?: ReactNode;
  /** End of the top bar: business switcher, notifications, account menu. */
  topBarEnd?: ReactNode;
  children: ReactNode;
};

/**
 * Application frame: top bar, optional side navigation, scrollable main content.
 * Shared shell: changes go through Developer B's review (DEV-B plan, section 0, item 7).
 */
export function AppShell({ nav, topBarEnd, children }: AppShellProps) {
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
          <span className="truncate text-subtitle font-semibold text-fg">Marketing OS</span>
        </div>
        {topBarEnd && <div className="flex min-w-0 items-center gap-2">{topBarEnd}</div>}
      </header>

      <div className="flex flex-1">
        {nav && (
          <nav
            aria-label="Main"
            className="sticky top-12 hidden h-[calc(100dvh-3rem)] w-64 shrink-0 overflow-y-auto bg-surface-subtle [scrollbar-width:thin] px-2 py-4 lg:block"
          >
            {nav}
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
