/** Mock API of my email choices (contracts shared/notifications.ts; D41): every member, only their own. */
import {
  notificationPreferencesSchema,
  updateNotificationPreferencesRequestSchema,
  type NotificationPreferences,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness } from '@/mocks/accounts';
import { getMockDb, saveMockDb, type MockDb } from '@/mocks/db';
import { handle, ok, parseInput, readBody } from '@/mocks/respond';

const ROUTE = `${API_BASE_URL}/api/v1/businesses/:businessId/notifications/preferences`;
type Params = { businessId: string };
type Email = NotificationPreferences['email'];
type MockDbWithPreferences = MockDb & { emailPreferences?: Record<string, Email> };

/** What the signed-in member chose in this business. */
export function mockEmailPreferences(db: MockDb, businessId: string): Email {
  const all = ((db as MockDbWithPreferences).emailPreferences ??= {});
  return (all[`${businessId} ${db.currentUserId}`] ??= { approvalsPending: true, failures: false });
}

const route =
  (write: boolean) =>
  ({ request, params }: { request: Request; params: Params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business } = requireBusiness(db, authenticate(request, db), params.businessId);
      const email = mockEmailPreferences(db, business.id);
      if (write) {
        const input = parseInput(
          updateNotificationPreferencesRequestSchema,
          await readBody(request),
        );
        email.approvalsPending = input.email.approvalsPending ?? email.approvalsPending;
        email.failures = input.email.failures ?? email.failures;
        saveMockDb();
      }
      return ok(notificationPreferencesSchema, { email });
    });

export const notificationPreferenceHandlers = [
  http.get<Params>(ROUTE, route(false)),
  http.patch<Params>(ROUTE, route(true)),
];
