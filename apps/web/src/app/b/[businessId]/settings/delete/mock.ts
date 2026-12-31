/**
 * Mock API of deleting a business (contracts shared/business-deletion.ts; D36). While it is scheduled, every other route of the
 * business answers the API's 403, so these handlers must come before the others.
 */
import {
  BUSINESS_LOCKED_REASON,
  businessDeletionSchema,
  type BusinessDeletion,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import {
  authenticate,
  idempotent,
  requireBusiness,
  requirePermission,
  type Auth,
} from '@/mocks/accounts';
import { getMockDb, saveMockDb, type MockDb } from '@/mocks/db';
import { conflict, forbidden, handle, ok } from '@/mocks/respond';

const BUSINESS = `${API_BASE_URL}/api/v1/businesses/:businessId`;
const GRACE_DAYS = 7;
/** Minutes, as in the API (and mocks/accounts.ts). */
const RECENT_LOGIN_MINUTES = 10;
type Params = { businessId: string };
type Scheduled = { requestedAt: string; dueAt: string; deleting: boolean };
type MockDbWithDeletions = MockDb & { deletions?: Record<string, Scheduled> };

/** By business ID; tests change it directly. */
export const mockDeletions = (db: MockDb): Record<string, Scheduled> =>
  ((db as MockDbWithDeletions).deletions ??= {});

function view(db: MockDb, businessId: string): BusinessDeletion {
  const own = mockDeletions(db)[businessId];
  return {
    status: own === undefined ? 'none' : own.deleting ? 'deleting' : 'scheduled',
    requestedAt: own?.requestedAt ?? null,
    dueAt: own?.dueAt ?? null,
    graceDays: GRACE_DAYS,
  };
}
function assertRecentLogin({ lastSignInAt }: Auth): void {
  if (lastSignInAt === null || Date.now() - lastSignInAt > RECENT_LOGIN_MINUTES * 60_000) {
    throw forbidden('Please sign in again to continue.', 'reauth_required', {
      maxAgeMinutes: RECENT_LOGIN_MINUTES,
    });
  }
}

type Call = { db: MockDb; auth: Auth; id: string; request: Request };
function route(change: boolean, answer: (call: Call) => Promise<Response> | Response) {
  return ({ request, params }: { request: Request; params: Params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (change) {
        requirePermission(role, 'business.owner');
        assertRecentLogin(auth);
      }
      const response = await answer({ db, auth, id: business.id, request });
      saveMockDb();
      return response;
    });
}

export const businessDeletionHandlers = [
  http.get<Params>(
    `${BUSINESS}/deletion`,
    route(false, ({ db, id }) => ok(businessDeletionSchema, view(db, id))),
  ),
  http.post<Params>(
    `${BUSINESS}/deletion`,
    route(true, ({ db, auth, id, request }) =>
      idempotent(request, auth, db, () => {
        if (mockDeletions(db)[id] !== undefined) {
          throw conflict('deletion_already_scheduled', 'The deletion is already scheduled.');
        }
        const now = Date.now();
        mockDeletions(db)[id] = {
          requestedAt: new Date(now).toISOString(),
          dueAt: new Date(now + GRACE_DAYS * 86_400_000).toISOString(),
          deleting: false,
        };
        return ok(businessDeletionSchema, view(db, id), 202);
      }),
    ),
  ),
  http.post<Params>(
    `${BUSINESS}/deletion/cancel`,
    route(true, ({ db, id }) => {
      const own = mockDeletions(db)[id];
      if (own === undefined) throw conflict('deletion_not_scheduled', 'No deletion is scheduled.');
      if (own.deleting) {
        throw conflict('deletion_started', 'It is too late: the data is being deleted.');
      }
      const { [id]: _gone, ...others } = mockDeletions(db);
      (db as MockDbWithDeletions).deletions = others;
      return ok(businessDeletionSchema, view(db, id));
    }),
  ),
  // Undefined: not locked, so the next handler that fits answers.
  ...[BUSINESS, `${BUSINESS}/*`].map((path) =>
    http.all<Params>(path, ({ params }) => {
      const own = mockDeletions(getMockDb())[params.businessId];
      if (own === undefined) return undefined;
      return handle(() =>
        Promise.reject(
          forbidden('This business is being deleted.', BUSINESS_LOCKED_REASON, { dueAt: own.dueAt }),
        ),
      );
    }),
  ),
];
