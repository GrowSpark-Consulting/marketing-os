import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import * as accounts from './accounts.js';
import {
  acceptInvitationRequestSchema,
  createBusinessRequestSchema,
  createInvitationRequestSchema,
  invitationSchema,
  updateBusinessRequestSchema,
} from './accounts.js';
import { hasPermission, PERMISSIONS, ROLE_PERMISSIONS, roleRank } from './permissions.js';

describe('permission map (D2)', () => {
  it('matches the table exactly', () => {
    expect(ROLE_PERMISSIONS).toEqual({
      owner: [...PERMISSIONS],
      admin: [
        'business.read',
        'drafts.write',
        'approvals.decide',
        'members.manage',
        'business.settings',
        'contacts.delete',
        'contacts.export',
        'media.delete',
      ],
      editor: ['business.read', 'drafts.write'],
      viewer: ['business.read'],
    });
    expect(hasPermission('viewer', 'drafts.write')).toBe(false);
    expect(hasPermission('admin', 'business.owner')).toBe(false);
    expect(hasPermission('admin', 'ai.pause')).toBe(false);
    expect(hasPermission('owner', 'business.owner')).toBe(true);
    for (const permission of ['contacts.delete', 'contacts.export', 'media.delete'] as const) {
      expect(hasPermission('admin', permission)).toBe(true);
      expect(hasPermission('editor', permission)).toBe(false);
      expect(hasPermission('viewer', permission)).toBe(false);
    }
  });

  it('ranks Owner > Admin > Editor > Viewer', () => {
    expect([roleRank('owner'), roleRank('admin'), roleRank('editor'), roleRank('viewer')]).toEqual([
      3, 2, 1, 0,
    ]);
  });
});

describe('account schemas', () => {
  it('trims names, validates time zone, currency, locale and country', () => {
    expect(
      createBusinessRequestSchema.parse({
        name: ' Acme ',
        timezone: 'Asia/Kolkata',
        currency: 'INR',
        locale: 'en-IN',
        country: 'IN',
      }),
    ).toEqual({
      name: 'Acme',
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      locale: 'en-IN',
      country: 'IN',
    });
    for (const bad of [
      { name: '' },
      { name: 'x'.repeat(101) },
      { name: 'A', timezone: 'Nowhere/City' },
      { name: 'A', currency: 'ABC' },
      { name: 'A', locale: '12' },
      { name: 'A', country: 'in' },
      { name: 'A', id: randomUUID() },
    ]) {
      expect(createBusinessRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it('an update needs at least one field', () => {
    expect(updateBusinessRequestSchema.safeParse({}).success).toBe(false);
    expect(updateBusinessRequestSchema.parse({ locale: 'hi-IN' })).toEqual({ locale: 'hi-IN' });
  });

  it('lower-cases invitation emails', () => {
    expect(
      createInvitationRequestSchema.parse({ email: ' Asha@Example.COM ', role: 'admin' }),
    ).toEqual({
      email: 'asha@example.com',
      role: 'admin',
    });
  });

  it('accepts only well-formed invitation tokens', () => {
    const secret = 'a'.repeat(43);
    expect(
      acceptInvitationRequestSchema.safeParse({ token: `${randomUUID()}.${secret}` }).success,
    ).toBe(true);
    for (const token of [
      '',
      'x.y',
      `${randomUUID()}.${secret}x`,
      `${randomUUID()}.${'+'.repeat(43)}`,
    ]) {
      expect(acceptInvitationRequestSchema.safeParse({ token }).success, token).toBe(false);
    }
  });

  it('responses are strict: an extra field (such as a token hash) is refused', () => {
    const invitation = {
      id: randomUUID(),
      email: 'a@example.com',
      role: 'viewer',
      status: 'pending',
      expiresAt: '2026-12-23T00:00:00.000Z',
      acceptedAt: null,
      revokedAt: null,
      invitedByUserId: randomUUID(),
      createdAt: '2026-12-16T00:00:00.000Z',
    };
    expect(invitationSchema.parse(invitation)).toEqual(invitation);
    expect(invitationSchema.safeParse({ ...invitation, tokenHash: 'x' }).success).toBe(false);
  });

  it('every schema converts to JSON Schema (OpenAPI-ready for day 7)', () => {
    const schemas: [string, z.ZodType][] = [];
    for (const [name, value] of Object.entries(accounts)) {
      if (value instanceof z.ZodType) schemas.push([name, value]);
    }
    expect(schemas.length).toBeGreaterThan(15);
    for (const [name, schema] of schemas) {
      expect(
        () => z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
        name,
      ).not.toThrow();
    }
  });
});
