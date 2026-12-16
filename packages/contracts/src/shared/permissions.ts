/**
 * The permission map (D2; Week 1 plan section 4; CLAUDE.md "Role permissions"). The API checks it
 * on every business route (requirePermission); the web app may use it to hide buttons, which is
 * never the security check (CLAUDE.md rule 11).
 *
 * | Permission          | Action (D2)                                              | Owner | Admin | Editor | Viewer |
 * | ------------------- | -------------------------------------------------------- | ----- | ----- | ------ | ------ |
 * | business.read       | See everything in the business                           | ✓     | ✓     | ✓      | ✓      |
 * | drafts.write        | Create and edit drafts (ads, pages, posts, messages)     | ✓     | ✓     | ✓      |        |
 * | approvals.decide    | Approve items in the Approvals inbox (V1 plan 9.7)       | ✓     | ✓     |        |        |
 * | members.manage      | Invite and remove members, change roles below Owner      | ✓     | ✓     |        |        |
 * | business.settings   | Business settings, limits and autonomy level             | ✓     | ✓     |        |        |
 * | business.owner      | Connected accounts, delete business, transfer ownership  | ✓ (with re-login)              |
 *
 * `business.owner` actions also need a recent sign-in (requireRecentLogin, CLAUDE.md rule 12).
 */
import { z } from 'zod';
import { ROLES, type Role } from './context.js';

export const PERMISSIONS = [
  'business.read',
  'drafts.write',
  'approvals.decide',
  'members.manage',
  'business.settings',
  'business.owner',
] as const;
export const permissionSchema = z.enum(PERMISSIONS);
export type Permission = z.infer<typeof permissionSchema>;

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = Object.freeze({
  owner: Object.freeze([...PERMISSIONS]),
  admin: Object.freeze([
    'business.read',
    'drafts.write',
    'approvals.decide',
    'members.manage',
    'business.settings',
  ] as const),
  editor: Object.freeze(['business.read', 'drafts.write'] as const),
  viewer: Object.freeze(['business.read'] as const),
});

export function hasPermission(role: Role, permission: Permission): boolean {
  return ROLE_PERMISSIONS[role].includes(permission);
}

/** Owner 3, Admin 2, Editor 1, Viewer 0: nobody may grant a role above their own (D2). */
export function roleRank(role: Role): number {
  return ROLES.length - 1 - ROLES.indexOf(role);
}
