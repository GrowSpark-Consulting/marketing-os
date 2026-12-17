/**
 * Looks up Clerk users by email (staging seed and cleanup scripts, day 7). Never used by the API's
 * request path. Returns only what our users table stores: Clerk user ID, verified email, name.
 */
import { createClerkClient } from '@clerk/backend';
import { CLERK_PROVIDER } from './clerk.js';

export interface ClerkDirectoryUser {
  provider: typeof CLERK_PROVIDER;
  providerUserId: string;
  /** Verified primary email, lower-cased. */
  email: string;
  name: string | null;
}

export interface ClerkDirectory {
  /** Users whose verified primary email is one of `emails` (case-insensitive). */
  findByEmails(emails: readonly string[]): Promise<ClerkDirectoryUser[]>;
}

export function createClerkDirectory(secretKey: string): ClerkDirectory {
  const clerk = createClerkClient({ secretKey });
  return {
    async findByEmails(emails) {
      const wanted = new Set(emails.map((e) => e.trim().toLowerCase()));
      if (wanted.size === 0) return [];
      const { data } = await clerk.users.getUserList({ emailAddress: [...wanted], limit: 100 });
      const found: ClerkDirectoryUser[] = [];
      for (const user of data) {
        const primary = user.primaryEmailAddress;
        if (primary === null || primary.verification?.status !== 'verified') continue;
        const email = primary.emailAddress.trim().toLowerCase();
        if (!wanted.has(email)) continue;
        const name = user.fullName?.trim() ?? '';
        found.push({
          provider: CLERK_PROVIDER,
          providerUserId: user.id,
          email,
          name: name === '' ? null : name,
        });
      }
      return found;
    },
  };
}
