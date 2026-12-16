'use client';

import { createContext, useContext, useSyncExternalStore } from 'react';
import { MenuIcon } from '@/components/ui/icons';

const STORAGE_KEY = 'mos.sidebar-collapsed';
const CHANGE_EVENT = 'mos:sidebar-collapsed';

function subscribe(onChange: () => void): () => void {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener('storage', onChange); // other tabs
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener('storage', onChange);
  };
}

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === '1';
  } catch {
    return false; // Storage blocked: always start expanded.
  }
}

/**
 * Whether the desktop sidebar is collapsed to icons, kept in localStorage so it survives reloads.
 * The server render (and hydration) always use the expanded sidebar.
 */
export function useSidebarCollapsed(): [boolean, (collapsed: boolean) => void] {
  const collapsed = useSyncExternalStore(subscribe, readCollapsed, () => false);
  const setCollapsed = (value: boolean) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, value ? '1' : '0');
    } catch {
      // Storage blocked: the change still applies until the page reloads.
    }
    window.dispatchEvent(new Event(CHANGE_EVENT));
  };
  return [collapsed, setCollapsed];
}

/** Tells the navigation inside the desktop sidebar to show icons only. */
export const SidebarContext = createContext<{ collapsed: boolean }>({ collapsed: false });

export function useSidebar(): { collapsed: boolean } {
  return useContext(SidebarContext);
}

/** The desktop button that collapses the sidebar to icons and expands it again. */
export function SidebarToggle({
  collapsed,
  onToggle,
  controls,
}: {
  collapsed: boolean;
  onToggle: () => void;
  controls: string;
}) {
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  return (
    <button
      type="button"
      aria-expanded={!collapsed}
      aria-controls={controls}
      title={label}
      onClick={onToggle}
      className="-ms-2 hidden size-8 place-items-center rounded-md text-fg hover:bg-surface-hover active:bg-surface-pressed lg:grid"
    >
      <MenuIcon />
      <span className="sr-only">{label}</span>
    </button>
  );
}
