/** Page tests against the mock API: a signed-in user of a seeded business. */
import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { BusinessProvider } from '@/components/business/business-context';
import type { MockDb } from '@/mocks/db';

export function signInAs(db: MockDb, email: string): void {
  const user = db.users.find((u) => u.email === email);
  if (!user) throw new Error(`No seeded user ${email}`);
  db.currentUserId = user.id;
}

export function businessOf(db: MockDb, name: string): BusinessResponse {
  const business = db.businesses.find((b) => b.name === name);
  const membership = db.memberships.find(
    (m) => m.businessId === business?.id && m.userId === db.currentUserId,
  );
  if (!business || !membership) throw new Error(`No membership in ${name}`);
  return { ...business, role: membership.role };
}

export function renderInBusiness(db: MockDb, name: string, page: ReactNode): BusinessResponse {
  const business = businessOf(db, name);
  const me: MeResponse = {
    user: { id: db.currentUserId, email: 'you@example.com', name: 'You (mock)' },
    businesses: [],
  };
  render(
    <BusinessProvider value={{ business, me, reload: () => undefined }}>{page}</BusinessProvider>,
  );
  return business;
}
