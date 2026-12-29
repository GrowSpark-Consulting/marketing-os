/**
 * The gateway's rules (Week 1 plan day 6; decision D16), shared by gateway.execute and approve:
 *
 * 1. Permission: the actor's role must have the action's permission. A member acts with their own
 *    role; the AI with the role of the member it acts for (it may never do `business.owner`
 *    actions: connected accounts, deleting the business; CLAUDE.md rule 12); the system has no role
 *    and may only request approval-class actions, never run them directly.
 * 2. The policy table (week 6, D39, policy-table.ts): for this action, the business's autonomy level and who asks: runs,
 *    runs within the limits, needs approval, or never. Floors no row can lower:
 *    - an action that always asks (`alwaysAsk`, day 23, D33) waits in the inbox, whoever requested it;
 *    - the AI never runs an approval-class action by itself on Manual or Assist, and on Autopilot only within the limits.
 * 3. Limits: for the AI on Autopilot, the action's spend, people reached and live change against `gateway.autopilot_limits`
 *    (not set → approval, as in Assist); for an Editor, the business's approval limits (`gateway.approval_limits`: how much
 *    a budget may change in a day, how many people a broadcast may reach).
 * 4. Ads (day 18, ad-guardrails.ts, D27): an action on ads stays within the ad account's monthly spend
 *    limit or is refused; a large budget change in one day, and the AI's changes in Assist, need approval
 *    even when the action itself does not.
 * 5. Consent (day 11, consent.ts): an action that messages contacts goes on with only the contacts
 *    who may be messaged on its channel; it is refused (409 `no_eligible_recipients`) only when
 *    nobody is left.
 */
import { hasPermission, type PolicyActor, type Role } from '@marketing-os/contracts';
import { ForbiddenError, getContext, ValidationError } from '@marketing-os/core';
import type { ActionDefinition, ActionLimits } from './actions.js';
import { adActionNeedsApproval, assistMayChangeAds, type AdAction } from './ad-guardrails.js';
import { outcomeOf, type AppliedPolicy } from './policy-table.js';
import { refusal } from './refusal.js';
import {
  AUTOPILOT_LIMITS_SETTING,
  autopilotLimitsSchema,
  readApprovalLimits,
  readSetting,
} from './settings.js';

/** The role the action is checked against, or undefined when the actor has none. */
export async function roleOf(userId: string | undefined): Promise<Role | undefined> {
  const ctx = getContext();
  if (ctx.actorType === 'user' && ctx.role !== undefined && userId === ctx.userId) return ctx.role;
  if (userId === undefined) return undefined;
  const membership = await ctx.db.membership.findFirst({
    where: { userId, status: 'active' },
    select: { role: true },
  });
  return membership?.role;
}

/** Throws (with the refusal) when the current actor may not request this action at all. */
export async function assertMayRequest(
  action: ActionDefinition,
  policy: AppliedPolicy,
): Promise<void> {
  const ctx = getContext();
  if (ctx.actorType === 'system') return assertPolicyAllows(policy, 'system', undefined);
  if (ctx.actorType === 'ai' && action.permission === 'business.owner') {
    throw refusal(
      'ai_owner_action',
      new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } }),
    );
  }
  // The routes ask for it too (requireRecentLogin): a route that forgets it still cannot get through here.
  if (
    (action.permission === 'business.owner' || (policy.recentLogin && ctx.actorType === 'user')) &&
    !ctx.recentLoginVerified
  ) {
    throw refusal(
      'reauth_required',
      new ForbiddenError('Sign in again to do this.', { details: { reason: 'reauth_required' } }),
    );
  }
  const role = await roleOf(ctx.userId);
  if (role === undefined) {
    throw refusal(
      'no_member',
      new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } }),
    );
  }
  if (!hasPermission(role, action.permission)) {
    throw refusal(
      'role_not_allowed',
      new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } }),
    );
  }
  await assertPolicyAllows(policy, ctx.actorType, role);
}

/** True when every measure the action declares is within the business's Autopilot limits. */
export async function withinAutopilotLimits(limits: ActionLimits | undefined): Promise<boolean> {
  const settings = await readSetting(AUTOPILOT_LIMITS_SETTING, autopilotLimitsSchema);
  if (settings === undefined) return false;
  if (limits === undefined) return true;
  if (limits.spend !== undefined) {
    const max = settings.maxSpend;
    if (max?.currency !== limits.spend.currency) return false;
    if (limits.spend.amountMinor > max.amountMinor) return false;
  }
  if (limits.peopleReached !== undefined) {
    if (settings.maxPeopleReached === undefined) return false;
    if (limits.peopleReached > settings.maxPeopleReached) return false;
  }
  if (limits.changesLive === true && settings.allowLiveChanges !== true) return false;
  return true;
}

export type Route =
  { kind: 'run'; selfApproved: boolean; autopilot: boolean } | { kind: 'approval' };

const levelNow = async () =>
  (await getContext().db.business.findFirst({ select: { autonomyLevel: true } }))?.autonomyLevel ??
  'manual';

/** Who asks, in the words of the policy table. A Viewer has no permission for any action. */
export const actorOf = (
  type: 'user' | 'ai' | 'system',
  role: Role | undefined,
): PolicyActor | undefined => (type !== 'user' ? type : role === 'viewer' ? undefined : role);

/**
 * Step 2, `never`: refused for this actor, now or by the time somebody approves it. `type`: who asked, with their role
 * today.
 */
export async function assertPolicyAllows(
  policy: AppliedPolicy,
  type: 'user' | 'ai' | 'system',
  role: Role | undefined,
): Promise<void> {
  const actor = actorOf(type, role);
  if (actor !== undefined && outcomeOf(policy, await levelNow(), actor) !== 'never') return;
  throw refusal(
    type === 'ai' ? 'ai_owner_action' : 'role_not_allowed',
    new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } }),
  );
}

/** Steps 2 to 4: run now or ask for approval. */
export async function route(
  action: ActionDefinition,
  policy: AppliedPolicy,
  input: unknown,
  ad?: AdAction,
  /** The contacts it messages: at least that many people are reached, whatever the action says. */
  recipients?: number,
): Promise<Route> {
  const declared = await action.limits(input, ad);
  const reached =
    recipients === undefined
      ? declared?.peopleReached
      : Math.max(declared?.peopleReached ?? 0, recipients);
  const withinLimits = () =>
    withinAutopilotLimits(
      reached === undefined ? declared : { ...declared, peopleReached: reached },
    );
  const ctx = getContext();
  const level = await levelNow();
  const role = ctx.actorType === 'user' ? await roleOf(ctx.userId) : undefined;
  const actor = actorOf(ctx.actorType, role);
  if (actor === undefined || (await action.alwaysAsk(input))) return { kind: 'approval' };

  const guarded = ad !== undefined && (await adActionNeedsApproval(ad, withinLimits));
  let outcome = outcomeOf(policy, level, actor);
  if (actor === 'owner' || actor === 'admin') {
    return outcome === 'runs' || outcome === 'confirm'
      ? { kind: 'run', selfApproved: action.needsApproval || guarded, autopilot: false }
      : { kind: 'approval' };
  }
  if (actor === 'ai') {
    if (action.needsApproval && outcome === 'runs') outcome = 'within_limits';
    if (action.needsApproval && level !== 'autopilot') outcome = 'approval';
    // The business may let the AI make small changes to a running ad in Assist (D27).
    if (
      outcome === 'approval' &&
      level === 'assist' &&
      ad !== undefined &&
      !action.needsApproval &&
      (await assistMayChangeAds())
    ) {
      outcome = 'runs';
    }
  }
  const run = {
    kind: 'run',
    selfApproved: false,
    autopilot: actor === 'ai' && (ad !== undefined || action.needsApproval),
  } as const;
  if (guarded) return { kind: 'approval' };
  if (outcome === 'runs') return run;
  if (outcome !== 'within_limits') return { kind: 'approval' };
  if (actor === 'ai') return (await withinLimits()) ? run : { kind: 'approval' };
  // An Editor: a budget was measured by the guardrail above; a broadcast by the number of people.
  if (ad?.budgetChange !== undefined) return run;
  const { broadcastPeople } = await readApprovalLimits();
  return broadcastPeople !== null && reached !== undefined && reached <= broadcastPeople
    ? run
    : { kind: 'approval' };
}

/** The AI must say why (CLAUDE.md rule 18): a non-empty reason, at most 1000 characters. */
export function aiReason(reason: string | null | undefined): string | null {
  const trimmed = reason?.trim() ?? '';
  if (trimmed === '') {
    const ctx = getContext();
    if (ctx.actorType === 'ai') {
      throw refusal(
        'ai_reason_required',
        new ValidationError('An AI action needs a reason.', {
          details: { reason: 'ai_reason_required' },
        }),
      );
    }
    return null;
  }
  if (trimmed.length > 1000) {
    throw refusal(
      'invalid_input',
      new ValidationError('The reason is too long (1000 characters at most).'),
    );
  }
  return trimmed;
}
