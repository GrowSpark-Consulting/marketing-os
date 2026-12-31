/**
 * MSW handlers for how new leads are answered (contracts shared/lead-replies.ts; D44), the `lead-replies` group. Every member
 * reads; Owner and Admin change (business.settings). The defaults are the contract's.
 */
import {
  LEAD_FOLLOW_UP_HOURS,
  LEAD_REPLY_RETURNING_HOURS,
  leadResponseSettingsSchema,
  updateLeadResponseSettingsRequestSchema,
  type LeadResponseSettings,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness, requirePermission } from './accounts';
import { getMockDb, saveMockDb, type MockDb } from './db';
import { handle, ok, parseInput, readBody } from './respond';

const ROUTE = `${API_BASE_URL}/api/v1/businesses/:businessId/lead-response/settings`;

export const DEFAULT_LEAD_RESPONSE: LeadResponseSettings = {
  replyAgainAfterHours: LEAD_REPLY_RETURNING_HOURS,
  remindAfterHours: LEAD_FOLLOW_UP_HOURS,
  quietHours: true,
};

type MockDbWithLeadResponse = MockDb & { leadResponse?: Record<string, LeadResponseSettings> };
const storedOf = (db: MockDb) => ((db as MockDbWithLeadResponse).leadResponse ??= {});

export function getMockLeadResponse(db: MockDb, businessId: string): LeadResponseSettings {
  return storedOf(db)[businessId] ?? DEFAULT_LEAD_RESPONSE;
}

type Params = { businessId: string };
function route(write: boolean) {
  return ({ request, params }: { request: Request; params: Params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const auth = authenticate(request, db);
      const { business, role } = requireBusiness(db, auth, params.businessId);
      if (write) {
        requirePermission(role, 'business.settings');
        const changes = parseInput(
          updateLeadResponseSettingsRequestSchema,
          await readBody(request),
        );
        const next = { ...getMockLeadResponse(db, business.id) };
        const { replyAgainAfterHours, remindAfterHours, quietHours } = changes;
        if (replyAgainAfterHours !== undefined) next.replyAgainAfterHours = replyAgainAfterHours;
        if (remindAfterHours !== undefined) next.remindAfterHours = remindAfterHours;
        if (quietHours !== undefined) next.quietHours = quietHours;
        storedOf(db)[business.id] = next;
        saveMockDb();
      }
      return ok(leadResponseSettingsSchema, getMockLeadResponse(db, business.id));
    });
}

export const leadResponseHandlers = [
  http.get<Params>(ROUTE, route(false)),
  http.patch<Params>(ROUTE, route(true)),
];
