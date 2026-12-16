import { randomUUID } from 'node:crypto';
import { ConflictError, ForbiddenError } from '@marketing-os/core';
import { describe, expect, it } from 'vitest';
import {
  hashInvitationSecret,
  invitationSecretMatches,
  invitationToken,
  newInvitationSecret,
  parseInvitationToken,
} from './invitation-token.js';
import {
  assertCanGrant,
  assertCanManage,
  isOwnershipChange,
  lastOwnerError,
} from './membership-rules.js';

describe('membership rules (D2)', () => {
  it('nobody grants a role above their own', () => {
    expect(() => {
      assertCanGrant('admin', 'owner');
    }).toThrow(ForbiddenError);
    expect(() => {
      assertCanGrant('editor', 'admin');
    }).toThrow(ForbiddenError);
    expect(() => {
      assertCanGrant('admin', 'admin');
    }).not.toThrow();
    expect(() => {
      assertCanGrant('owner', 'owner');
    }).not.toThrow();
  });

  it('an Admin cannot change or remove an Owner; an Owner can', () => {
    expect(() => {
      assertCanManage('admin', 'owner');
    }).toThrow(ForbiddenError);
    expect(() => {
      assertCanManage('admin', 'admin');
    }).not.toThrow();
    expect(() => {
      assertCanManage('owner', 'owner');
    }).not.toThrow();
  });

  it('ownership changes are those that touch the Owner role', () => {
    expect(isOwnershipChange('owner', 'admin')).toBe(true);
    expect(isOwnershipChange('admin', 'owner')).toBe(true);
    expect(isOwnershipChange('owner', undefined)).toBe(true);
    expect(isOwnershipChange('editor', 'admin')).toBe(false);
    expect(lastOwnerError()).toBeInstanceOf(ConflictError);
    expect(lastOwnerError().details).toEqual({ reason: 'last_owner' });
  });
});

describe('invitation tokens', () => {
  it('32 random bytes, only the SHA-256 hash is kept', () => {
    const { secret, tokenHash } = newInvitationSecret();
    expect(Buffer.from(secret, 'base64url')).toHaveLength(32);
    expect(tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(tokenHash).toBe(hashInvitationSecret(secret));
    expect(tokenHash).not.toContain(secret);
    expect(newInvitationSecret().secret).not.toBe(secret);
  });

  it('round-trips the token and checks the secret in constant time', () => {
    const id = randomUUID();
    const { secret, tokenHash } = newInvitationSecret();
    expect(parseInvitationToken(invitationToken(id, secret))).toEqual({ invitationId: id, secret });
    expect(invitationSecretMatches(secret, tokenHash)).toBe(true);
    expect(invitationSecretMatches(newInvitationSecret().secret, tokenHash)).toBe(false);
    expect(invitationSecretMatches(secret, 'abc')).toBe(false);
  });
});
