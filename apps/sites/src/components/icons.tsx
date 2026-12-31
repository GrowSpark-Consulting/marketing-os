/** The feature icons a section can pick (contracts `FEATURE_ICONS`): simple line drawings of our own, no icon library. */
import type { FEATURE_ICONS } from '@marketing-os/contracts';

type FeatureIconName = (typeof FEATURE_ICONS)[number];

const PATHS: Readonly<Record<FeatureIconName, string>> = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8-4.3-4.1 5.9-.8z',
  heart: 'M12 20s-7.5-4.6-7.5-10A4.2 4.2 0 0112 7.6 4.2 4.2 0 0119.5 10c0 5.4-7.5 10-7.5 10z',
  shield: 'M12 3l7.5 3v5.5c0 4.6-3.2 8.2-7.5 9.5-4.3-1.3-7.5-4.9-7.5-9.5V6z',
  clock: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM12 7.5V12l3 2',
  phone:
    'M6.5 3.5h3l1.5 4-2 1.3a10 10 0 006.2 6.2l1.3-2 4 1.5v3a2 2 0 01-2 2A16.5 16.5 0 014.5 5.5a2 2 0 012-2z',
  map_pin:
    'M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0113 0c0 4.8-6.5 11-6.5 11zM12 7.5a2.5 2.5 0 100 5 2.5 2.5 0 000-5z',
  leaf: 'M5 19c0-8 5-13.5 14-14 .5 9-5 14-13 14zM5 19l7-7',
  sparkles:
    'M10 3.5l1.6 4.4 4.4 1.6-4.4 1.6L10 15.5l-1.6-4.4L4 9.5l4.4-1.6zM17.5 14l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z',
  users:
    'M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20a6.5 6.5 0 0113 0M16 4.3a3.5 3.5 0 010 6.4M18 14.2a6.5 6.5 0 013.5 5.8',
  award: 'M12 3.5a5.5 5.5 0 100 11 5.5 5.5 0 000-11zM8.8 13.5L7.5 21l4.5-2.5 4.5 2.5-1.3-7.5',
  thumbs_up:
    'M7.5 10.5v10h-3v-10zM7.5 10.5L11 3.5a2 2 0 012 2v3.5h5.5a2 2 0 012 2.3l-1.2 7a2 2 0 01-2 1.7H7.5',
  tools:
    'M14.5 6.5a4 4 0 015 5L18 13 11 6l1.5-1.5a4 4 0 012 2zM11 6L3.5 13.5l3 3L14 9M13.5 14.5l5 5',
  truck:
    'M2.5 6.5h11v9h-11zM13.5 9.5h4l3 3v3h-7zM6.5 18.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3zM17 18.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z',
  wallet: 'M3.5 6.5h15a2 2 0 012 2v9a2 2 0 01-2 2h-15zM3.5 6.5l11-3v3M16 13h2',
  smile: 'M12 3.5a8.5 8.5 0 100 17 8.5 8.5 0 000-17zM8.5 14a4.5 4.5 0 007 0M9 9.5h.01M15 9.5h.01',
};

export function FeatureIcon({ name }: { name: FeatureIconName }) {
  return (
    <svg
      className="s-icon"
      viewBox="0 0 24 24"
      width="28"
      height="28"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function WhatsappIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="24"
      height="24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M4 20l1.3-4A8.5 8.5 0 1112 20.5a8.4 8.4 0 01-4-1z" />
      <path d="M9 8.5c0 3.5 3 6.5 6.5 6.5l1-1.5-2-1-1 1a4.5 4.5 0 01-2.5-2.5l1-1-1-2z" />
    </svg>
  );
}
