'use client';

import type { BusinessResponse, MeResponse } from '@marketing-os/contracts';
import { createContext, useContext, type ReactNode } from 'react';

export type BusinessContextValue = {
  /** The business in the URL, with the signed-in user's role in it. */
  business: BusinessResponse;
  me: MeResponse;
  /** Load the business and /me again (after a rename or a role change). */
  reload: () => void;
};

const BusinessContext = createContext<BusinessContextValue | null>(null);

export function BusinessProvider({
  value,
  children,
}: {
  value: BusinessContextValue;
  children: ReactNode;
}) {
  return <BusinessContext value={value}>{children}</BusinessContext>;
}

/** The current business. Only inside /b/{businessId}/… pages. */
export function useBusiness(): BusinessContextValue {
  const value = useContext(BusinessContext);
  if (value === null) throw new Error('useBusiness must be used inside a business page.');
  return value;
}
