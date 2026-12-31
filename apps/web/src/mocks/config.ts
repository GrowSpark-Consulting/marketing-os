/**
 * Which mock groups are on. `NEXT_PUBLIC_API_MOCKS` is a comma-separated list of groups (for example
 * `accounts`); empty or unset means every request goes to the real API. Each group covers one
 * contract file, so a screen moves to the real API by removing its group once Dev A's endpoint is
 * merged (Frontend Plan, "Working rules"). Mocks never run in a production build.
 *
 * This file must not import msw, so the API client can check it without loading the mocks.
 */
export const MOCK_GROUPS = [
  'accounts',
  'ai',
  'approvals',
  'notifications',
  'activity',
  'brain',
  'campaigns',
  'connections',
  'contact-imports',
  'contacts',
  'lead-forms',
  'lead-replies',
  'media',
  'meta-dashboard',
  'onboarding',
  'dashboard',
  'website',
] as const;
export type MockGroup = (typeof MOCK_GROUPS)[number];

export function parseMockGroups(value: string | undefined): MockGroup[] {
  const requested = (value ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  const unknown = requested.filter((part) => !(MOCK_GROUPS as readonly string[]).includes(part));
  if (unknown.length > 0) {
    console.warn(
      `[mock api] Unknown group(s) in NEXT_PUBLIC_API_MOCKS: ${unknown.join(', ')}. Known: ${MOCK_GROUPS.join(', ')}.`,
    );
  }
  return MOCK_GROUPS.filter((group) => requested.includes(group));
}

export const ENABLED_MOCK_GROUPS: readonly MockGroup[] =
  process.env.NODE_ENV === 'production' ? [] : parseMockGroups(process.env.NEXT_PUBLIC_API_MOCKS);
