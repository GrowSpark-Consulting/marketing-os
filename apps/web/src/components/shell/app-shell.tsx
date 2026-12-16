import { type ReactNode } from 'react';

export type AppShellProps = {
  /** Side navigation. Shown from the lg breakpoint; the sidebar and its mobile drawer come on Day 2. */
  nav?: ReactNode;
  /** End of the top bar: business switcher, notifications, account menu (Day 2 onwards). */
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

      <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center justify-between gap-4 bg-surface px-4 shadow-bar sm:px-6">
        <span className="text-subtitle font-semibold text-fg">Marketing OS</span>
        {topBarEnd && <div className="flex items-center gap-2">{topBarEnd}</div>}
      </header>

      <div className="flex flex-1">
        {nav && (
          <nav
            aria-label="Main"
            className="hidden w-60 shrink-0 bg-surface-subtle px-2 py-4 lg:block"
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
