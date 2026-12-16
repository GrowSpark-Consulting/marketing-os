/**
 * The sign-in adapter (Week 1 plan day 3; D1). The provider only proves who the person is; our
 * database owns users, businesses, memberships and roles. Nothing outside packages/core/src/sign-in
 * knows which provider we use: the API depends on this interface only.
 *
 * Implementations:
 * - createClerkSignIn (clerk.ts): the production provider (D1).
 * - createTestSignIn (test-adapter.ts): signed test tokens for tests and CI, which never call Clerk.
 */

export interface VerifiedSession {
  /** Stored in users.provider, e.g. "clerk" or "test". */
  provider: string;
  /** The provider's user ID (users.provider_user_id). */
  providerUserId: string;
  /** The verified primary email, lower-cased. */
  email: string;
  name: string | null;
  /**
   * When the person last proved who they are (signed in or re-verified), or null if unknown. Used by
   * requireRecentLogin (CLAUDE.md rule 12). Precision: about one minute.
   */
  lastSignInAt: Date | null;
}

export interface SignInAdapter {
  readonly provider: string;
  /**
   * Verifies a session token from `Authorization: Bearer …`.
   * Throws UnauthenticatedError (401) for a missing, invalid or expired token, or a person without a
   * verified email; ServiceUnavailableError (503) when the provider cannot be reached.
   */
  verifySession(token: string): Promise<VerifiedSession>;
}
