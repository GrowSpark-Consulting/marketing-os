/**
 * Mock API of the two AI control screens (…/settings/ai and …/settings/autonomy), with the API's rules: every member reads, an
 * Owner pauses, Owner and Admin change the limits. For tests and for working without the API.
 */
import {
  aiPauseSchema,
  autonomySchema,
  updateAiPauseRequestSchema,
  updateAutonomyRequestSchema,
  type ActionPolicy,
  type AiPause,
  type Autonomy,
  type Permission,
  type PolicyOutcome,
} from '@marketing-os/contracts';
import { delay, http } from 'msw';
import { API_BASE_URL } from '@/lib/api/client';
import { authenticate, requireBusiness, requirePermission } from '@/mocks/accounts';
import { getMockDb, saveMockDb, type MockDb } from '@/mocks/db';
import { handle, ok, parseInput, readBody } from '@/mocks/respond';

const BUSINESS = `${API_BASE_URL}/api/v1/businesses/:businessId`;
type Params = { businessId: string };

const KEEPS_RUNNING = [
  'Instant replies to new leads, with an approved template',
  'Automations that are already on',
];

/** Owner and Admin, Editor, then the AI on Manual, Assist and Autopilot. */
function row(
  actionType: string,
  label: string,
  group: ActionPolicy['group'],
  editor: PolicyOutcome,
  ai: readonly [PolicyOutcome, PolicyOutcome, PolicyOutcome],
): ActionPolicy {
  const at = (own: PolicyOutcome) =>
    ({ owner: 'runs', admin: 'runs', editor, ai: own, system: 'approval' }) as const;
  return {
    actionType,
    label,
    group,
    recentLogin: false,
    rules: { manual: at(ai[0]), assist: at(ai[1]), autopilot: at(ai[2]) },
  };
}
const POLICY: ActionPolicy[] = [
  row('meta.campaign.publish', 'Launch a new ad campaign or boost a post', 'ads', 'approval', [
    'approval',
    'approval',
    'within_limits',
  ]),
  row('meta.campaign.budget', 'Change the budget of a running campaign', 'ads', 'within_limits', [
    'approval',
    'approval',
    'within_limits',
  ]),
  row('site.publish', 'Publish a website', 'website', 'approval', [
    'approval',
    'approval',
    'approval',
  ]),
  row(
    'lead.instant_reply',
    'Reply to a new lead with an approved template',
    'automations',
    'runs',
    ['approval', 'runs', 'runs'],
  ),
];

type AiControl = { pause: AiPause['pausedByOwner']; platform: boolean; autonomy: Autonomy };
type MockDbWithAiControl = MockDb & { aiControl?: Record<string, AiControl> };

/** What is stored for a business; tests change it directly. */
export function mockAiControl(db: MockDb, businessId: string): AiControl {
  const all = ((db as MockDbWithAiControl).aiControl ??= {});
  return (all[businessId] ??= {
    pause: null,
    platform: false,
    autonomy: {
      autonomyLevel: db.businesses.find((b) => b.id === businessId)?.autonomyLevel ?? 'assist',
      limits: {
        budgetChangePerDay: { amountMinor: 200_000, currency: 'INR' },
        budgetChangePercentPerDay: 20,
        autopilotSpend: null,
        autopilotPeople: null,
        autopilotLiveChanges: false,
      },
      approvalExpiryHours: null,
      materialChanges: ['text_rewritten', 'offer_changed'],
      policy: POLICY,
    },
  });
}

function route(
  permission: Permission,
  answer: (control: AiControl, db: MockDb, request: Request) => Promise<Response>,
) {
  return ({ request, params }: { request: Request; params: Params }) =>
    handle(async () => {
      await delay();
      const db = getMockDb();
      const { business, role } = requireBusiness(db, authenticate(request, db), params.businessId);
      requirePermission(role, permission);
      const response = await answer(mockAiControl(db, business.id), db, request);
      saveMockDb();
      return response;
    });
}

const pauseView = (control: AiControl) =>
  ok(aiPauseSchema, {
    pausedByOwner: control.pause,
    pausedByPlatform: control.platform,
    keepsRunning: KEEPS_RUNNING,
  });

export const aiControlHandlers = [
  http.get<Params>(
    `${BUSINESS}/ai/pause`,
    route('business.read', (control) => Promise.resolve(pauseView(control))),
  ),
  http.put<Params>(
    `${BUSINESS}/ai/pause`,
    route('ai.pause', async (control, db, request) => {
      const { paused } = parseInput(updateAiPauseRequestSchema, await readBody(request));
      const user = db.users.find((u) => u.id === db.currentUserId);
      if (!paused) control.pause = null;
      else {
        control.pause ??= {
          since: new Date().toISOString(),
          by: { userId: db.currentUserId, name: user?.name ?? null },
        };
      }
      return pauseView(control);
    }),
  ),
  http.get<Params>(
    `${BUSINESS}/autonomy`,
    route('business.read', (control) => Promise.resolve(ok(autonomySchema, control.autonomy))),
  ),
  http.patch<Params>(
    `${BUSINESS}/autonomy`,
    route('business.settings', async (control, _db, request) => {
      const { limits, ...rest } = parseInput(updateAutonomyRequestSchema, await readBody(request));
      const next = { ...control.autonomy, limits: { ...control.autonomy.limits } };
      Object.assign(next, JSON.parse(JSON.stringify(rest)));
      Object.assign(next.limits, JSON.parse(JSON.stringify(limits ?? {})));
      control.autonomy = next;
      return ok(autonomySchema, next);
    }),
  ),
];
