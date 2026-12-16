/**
 * Invitation tokens (Week 1 plan day 3): `<invitation id>.<secret>`, where the secret is 32 random
 * bytes (base64url, 43 characters). Only SHA-256(secret) is stored. The ID part lets accept find the
 * row by primary key; the secret proves the holder received the email. Comparison is constant-time.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

export const INVITATION_SECRET_BYTES = 32;
export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

export function hashInvitationSecret(secret: string): string {
  return createHash('sha256').update(secret, 'utf8').digest('hex');
}

export function newInvitationSecret(): { secret: string; tokenHash: string } {
  const secret = randomBytes(INVITATION_SECRET_BYTES).toString('base64url');
  return { secret, tokenHash: hashInvitationSecret(secret) };
}

export function invitationToken(invitationId: string, secret: string): string {
  return `${invitationId}.${secret}`;
}

/** Splits a token already validated by acceptInvitationRequestSchema. */
export function parseInvitationToken(token: string): { invitationId: string; secret: string } {
  const dot = token.indexOf('.');
  return { invitationId: token.slice(0, dot), secret: token.slice(dot + 1) };
}

export function invitationSecretMatches(secret: string, tokenHash: string): boolean {
  const given = Buffer.from(hashInvitationSecret(secret), 'hex');
  const stored = Buffer.from(tokenHash, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}
