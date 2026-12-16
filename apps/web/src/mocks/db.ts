/**
 * The mock API's data: users, businesses, memberships and invitations, like the API's tables.
 * In the browser it is kept in sessionStorage so it survives reloads within a tab; in tests it lives
 * in memory. `resetMockDb()` restores the seed.
 *
 * Seed (the signed-in user is always "you"):
 * - Sunrise Dental: you are Owner; an Admin, an Editor, a Viewer and one pending invitation.
 * - Green Leaf Café: you are Admin (the Owner is someone else).
 * - Metro Fitness: you are Viewer.
 * - Lotus Yoga Studio: you are not a member, but have a pending invitation (see the console for
 *   its link, as the API's local email sender logs it).
 */
import type { Role } from '@marketing-os/contracts';

export type MockUser = { id: string; email: string; name: string | null };

export type MockBusiness = {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  currency: string;
  locale: string;
  country: string;
  status: 'active' | 'suspended';
  autonomyLevel: 'manual' | 'assist' | 'autopilot';
  createdAt: string;
  updatedAt: string;
};

export type MockMembership = {
  id: string;
  businessId: string;
  userId: string;
  role: Role;
  status: 'active' | 'removed';
  joinedAt: string;
};

export type MockInvitation = {
  id: string;
  businessId: string;
  email: string;
  role: Role;
  /** The random part of the token; the token is `<id>.<secret>`. */
  secret: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
  invitedByUserId: string;
  createdAt: string;
};

/** A stored response for an Idempotency-Key, replayed when the same key is sent again. */
export type MockReplay = { status: number; body: unknown };

export type MockDb = {
  currentUserId: string;
  users: MockUser[];
  businesses: MockBusiness[];
  memberships: MockMembership[];
  invitations: MockInvitation[];
  replays: Record<string, MockReplay>;
};

export const INVITATION_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const STORAGE_KEY = 'mos.mock-db';

// ---- IDs and secrets -------------------------------------------------------------------------------

let lastMs = 0;
let sequence = 0;

/** UUID v7 (D6): 48-bit millisecond time, then random bits; increasing within one millisecond too. */
export function uuidv7(now: number = Date.now()): string {
  if (now <= lastMs) {
    sequence += 1;
  } else {
    lastMs = now;
    sequence = 0;
  }
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const ms = lastMs;
  for (let i = 0; i < 6; i += 1) bytes[i] = Math.floor(ms / 2 ** (8 * (5 - i))) % 256;
  bytes[6] = 0x70 | ((sequence >> 8) & 0x0f);
  bytes[7] = sequence & 0xff;
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 32 random bytes as 43 base64url characters, like the API's invitation secret. */
export function newSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');
}

const SLUG_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';

/** Same shape as the API's slugs: the name in lower case plus a random suffix. */
export function makeSlug(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/g, '');
  const suffix = [...crypto.getRandomValues(new Uint8Array(6))]
    .map((b) => SLUG_ALPHABET[b % SLUG_ALPHABET.length])
    .join('');
  return `${base === '' ? 'business' : base}-${suffix}`;
}

// ---- Seed ------------------------------------------------------------------------------------------

function seed(): MockDb {
  const start = Date.now() - 30 * DAY_MS;
  let tick = 0;
  const at = () => {
    tick += 1;
    return start + tick * 60_000;
  };
  const iso = (ms: number) => new Date(ms).toISOString();

  const user = (email: string, name: string | null): MockUser => ({
    id: uuidv7(at()),
    email,
    name,
  });
  const you = user('you@example.com', 'You (mock)');
  const priya = user('priya@example.com', 'Priya Sharma');
  const arjun = user('arjun@example.com', 'Arjun Mehta');
  const meera = user('meera@example.com', null);
  const kavya = user('kavya@example.com', 'Kavya Iyer');
  const rahul = user('rahul@example.com', 'Rahul Verma');
  const anita = user('anita@example.com', 'Anita Rao');

  const business = (name: string): MockBusiness => {
    const created = iso(at());
    return {
      id: uuidv7(at()),
      name,
      slug: makeSlug(name),
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      locale: 'en-IN',
      country: 'IN',
      status: 'active',
      autonomyLevel: 'assist',
      createdAt: created,
      updatedAt: created,
    };
  };
  const dental = business('Sunrise Dental');
  const cafe = business('Green Leaf Café');
  const fitness = business('Metro Fitness');
  const yoga = business('Lotus Yoga Studio');

  const member = (b: MockBusiness, u: MockUser, role: Role): MockMembership => ({
    id: uuidv7(at()),
    businessId: b.id,
    userId: u.id,
    role,
    status: 'active',
    joinedAt: iso(at()),
  });
  const invitation = (b: MockBusiness, email: string, role: Role, by: MockUser): MockInvitation => {
    const created = at();
    return {
      id: uuidv7(created),
      businessId: b.id,
      email,
      role,
      secret: newSecret(),
      expiresAt: iso(Date.now() + INVITATION_LIFETIME_MS),
      acceptedAt: null,
      revokedAt: null,
      invitedByUserId: by.id,
      createdAt: iso(created),
    };
  };

  return {
    currentUserId: you.id,
    users: [you, priya, arjun, meera, kavya, rahul, anita],
    businesses: [dental, cafe, fitness, yoga],
    memberships: [
      member(dental, you, 'owner'),
      member(dental, priya, 'admin'),
      member(dental, arjun, 'editor'),
      member(dental, meera, 'viewer'),
      member(cafe, kavya, 'owner'),
      member(cafe, you, 'admin'),
      member(fitness, rahul, 'owner'),
      member(fitness, you, 'viewer'),
      member(yoga, anita, 'owner'),
    ],
    invitations: [
      invitation(dental, 'new.hire@example.com', 'editor', you),
      invitation(yoga, you.email, 'editor', anita),
    ],
    replays: {},
  };
}

// ---- Storage ---------------------------------------------------------------------------------------

let memory: MockDb | undefined;

function storage(): Storage | undefined {
  return typeof window === 'undefined' ? undefined : window.sessionStorage;
}

/** The current data (loaded from sessionStorage in the browser, seeded the first time). */
export function getMockDb(): MockDb {
  if (memory) return memory;
  const saved = storage()?.getItem(STORAGE_KEY);
  if (saved) {
    try {
      memory = JSON.parse(saved) as MockDb;
      return memory;
    } catch {
      // A broken copy: start again from the seed.
    }
  }
  memory = seed();
  saveMockDb();
  return memory;
}

/** Persists the current data after a change. */
export function saveMockDb(): void {
  if (memory) storage()?.setItem(STORAGE_KEY, JSON.stringify(memory));
}

/** Restores the seed (new IDs and invitation tokens). */
export function resetMockDb(): MockDb {
  memory = seed();
  saveMockDb();
  return memory;
}

/** The invitation link the API would email, for testing the accept page against the mocks. */
export function invitationLink(invitation: MockInvitation, origin: string): string {
  return `${origin}/invitations/accept#token=${invitation.id}.${invitation.secret}`;
}
