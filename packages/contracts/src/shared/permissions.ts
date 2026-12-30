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
 * | ai.pause            | Pause and resume all AI of the business (Week 6, D41)    | ✓     |       |        |        |
 * | contacts.delete     | Delete (soft) and restore contacts (Week 2 plan day 11)  | ✓     | ✓     |        |        |
 * | contacts.export     | Export contacts or leads to CSV (logged; D19)            | ✓     | ✓     |        |        |
 * | media.delete        | Delete media library files (D22)                         | ✓     | ✓     |        |        |
 *
 * `ai.pause` is the Owner's emergency switch, so it asks for no new sign-in.
 * `business.owner` actions also need a recent sign-in (requireRecentLogin, CLAUDE.md rule 12).
 * The last three (18 Dec 2026, D19, D22) are Admin-and-above actions on shared business data that
 * are not "settings": a key of their own keeps each check readable and lets the rule change alone.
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
  'ai.pause',
  'contacts.delete',
  'contacts.export',
  'media.delete',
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
    'contacts.delete',
    'contacts.export',
    'media.delete',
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
