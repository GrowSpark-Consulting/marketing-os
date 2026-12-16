import { ROLES, roleRank, type Role } from '@marketing-os/contracts';

export const ROLE_LABELS: Record<Role, string> = {
  owner: 'Owner',
  admin: 'Admin',
  editor: 'Editor',
  viewer: 'Viewer',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  owner: 'Everything, including connected accounts and deleting the business',
  admin: 'Approvals, team, settings and limits',
  editor: 'Create and edit drafts',
  viewer: 'See everything, change nothing',
};

/** Roles someone with `role` may give (D2: nobody grants a role above their own). */
export function grantableRoles(role: Role): Role[] {
  return ROLES.filter((candidate) => roleRank(candidate) <= roleRank(role));
}

/** A date in the business's timezone and locale (CLAUDE.md rule 15). */
export function formatDate(iso: string, business: { locale: string; timezone: string }): string {
  try {
    return new Intl.DateTimeFormat(business.locale, {
      dateStyle: 'medium',
      timeZone: business.timezone,
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toISOString().slice(0, 10);
  }
}
