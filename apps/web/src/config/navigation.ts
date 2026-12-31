/**
 * The business sidebar: four groups, in order. An item with `path` links to
 * /b/{businessId}{path} (D5); an item without one has no screen yet and shows as "Soon".
 * When a screen is built, give its item a path.
 */
export type NavIcon =
  | 'overview'
  | 'tasks'
  | 'approvals'
  | 'activity'
  | 'megaphone'
  | 'contacts'
  | 'globe'
  | 'document'
  | 'calendar'
  | 'chat'
  | 'mail'
  | 'image'
  | 'sparkle'
  | 'lightbulb'
  | 'chart'
  | 'people'
  | 'link'
  | 'settings';

export type NavItem = {
  label: string;
  icon: NavIcon;
  /** Below /b/{businessId}; '' is the business home. Omitted: not built yet. */
  path?:
    | ''
    | '/approvals'
    | '/activity'
    | '/ads'
    | '/brain'
    | '/contacts'
    | '/media'
    | '/settings'
    | '/settings/connections'
    | '/settings/team'
    | '/website';
  /** Active only on this exact path (not on the pages below it). */
  exact?: boolean;
  /** Pages of this item that live under another path. */
  alsoActive?: readonly string[];
};

export type NavGroup = { label: string; items: readonly NavItem[] };

export const NAVIGATION: readonly NavGroup[] = [
  {
    label: 'Workspace',
    items: [
      { label: 'Overview', icon: 'overview', path: '', exact: true },
      { label: 'My Tasks', icon: 'tasks' },
      { label: 'Approvals', icon: 'approvals', path: '/approvals' },
      { label: 'Activity', icon: 'activity', path: '/activity' },
    ],
  },
  {
    label: 'Marketing',
    items: [
      {
        label: 'Meta Ads',
        icon: 'megaphone',
        path: '/ads',
        // The "new lead" notification links to /leads.
        alsoActive: ['/leads'],
      },
      { label: 'Contacts & Leads', icon: 'contacts', path: '/contacts' },
      { label: 'Website', icon: 'globe', path: '/website' },
      { label: 'Blog & SEO', icon: 'document' },
      { label: 'Social Media', icon: 'calendar' },
      { label: 'WhatsApp', icon: 'chat' },
      { label: 'Email', icon: 'mail' },
      { label: 'Media Library', icon: 'image', path: '/media' },
    ],
  },
  {
    label: 'Intelligence',
    items: [
      { label: 'AI Assistant', icon: 'sparkle' },
      { label: 'Business Brain', icon: 'lightbulb', path: '/brain' },
      { label: 'Analytics', icon: 'chart' },
    ],
  },
  {
    label: 'Administration',
    items: [
      { label: 'Team & Roles', icon: 'people', path: '/settings/team' },
      { label: 'Connected Accounts', icon: 'link', path: '/settings/connections' },
      { label: 'Settings', icon: 'settings', path: '/settings', exact: true },
    ],
  },
];
