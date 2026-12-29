/**
 * The gateway's rules (Week 1 plan day 6; decision D16), shared by gateway.execute and approve:
 *
 * 1. Permission: the actor's role must have the action's permission. A member acts with their own
 *    role; the AI with the role of the member it acts for (it may never do `business.owner`
 *    actions: connected accounts, deleting the business; CLAUDE.md rule 12); the system has no role
 *    and may only request approval-class actions, never run them directly.
 * 2. Autonomy (approval-class actions only):
 *    - an action that always asks (`alwaysAsk`, day 23, D33) waits in the inbox, whoever requested it;
 *    - a member who may approve (Owner, Admin) runs their own action directly: self-approved;
 *    - an Editor's action, and every system action, needs approval;
 *    - the AI: Manual and Assist → approval; Autopilot → runs only within the business's limits
 *      (`gateway.autopilot_limits`; not set → approval, as in Assist).
 * 3. Limits: the action's spend, people reached and live change against those limits.
 * 4. Ads (day 18, ad-guardrails.ts, D27): an action on ads stays within the ad account's monthly spend
 *    limit or is refused; a large budget change in one day, and the AI's changes in Assist, need approval
 *    even when the action itself does not.
 * 5. Consent (day 11, consent.ts): an action that messages contacts goes on with only the contacts
 *    who may be messaged on its channel; it is refused (409 `no_eligible_recipients`) only when
 *    nobody is left.
 */
import { hasPermission, type Role } from '@marketing-os/contracts';
import { ForbiddenError, getContext, ValidationError } from '@marketing-os/core';
import type { ActionDefinition, ActionLimits } from './actions.js';
import { adActionNeedsApproval, type AdAction } from './ad-guardrails.js';
import { refusal } from './refusal.js';
import { AUTOPILOT_LIMITS_SETTING, autopilotLimitsSchema, readSetting } from './settings.js';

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
export async function assertMayRequest(action: ActionDefinition): Promise<void> {
  const ctx = getContext();
  if (ctx.actorType === 'system') return;
  if (ctx.actorType === 'ai' && action.permission === 'business.owner') {
    throw refusal(
      'ai_owner_action',
      new ForbiddenError(undefined, { details: { reason: 'role_not_allowed' } }),
    );
  }
  // The routes ask for it too (requireRecentLogin): a route that forgets it still cannot get through here.
  if (action.permission === 'business.owner' && !ctx.recentLoginVerified) {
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

/** Steps 2 to 4: run now or ask for approval. */
export async function route(
  action: ActionDefinition,
  input: unknown,
  ad?: AdAction,
  /** The contacts it messages: at least that many people are reached, whatever the action says. */
  recipients?: number,
): Promise<Route> {
  const withinLimits = () => {
    const limits = action.limits(input, ad);
    return withinAutopilotLimits(
      recipients === undefined
        ? limits
        : { ...limits, peopleReached: Math.max(limits?.peopleReached ?? 0, recipients) },
    );
  };
  const guarded = ad !== undefined && (await adActionNeedsApproval(ad, withinLimits));
  const ctx = getContext();
  if (!action.needsApproval && !guarded) {
    return {
      kind: 'run',
      selfApproved: false,
      autopilot: ad !== undefined && ctx.actorType === 'ai',
    };
  }
  if (await action.alwaysAsk(input)) return { kind: 'approval' };
  if (ctx.actorType === 'user') {
    const role = await roleOf(ctx.userId);
    return role !== undefined && hasPermission(role, 'approvals.decide')
      ? { kind: 'run', selfApproved: true, autopilot: false }
      : { kind: 'approval' };
  }
  if (ctx.actorType === 'ai' && !guarded) {
    const business = await ctx.db.business.findFirst({ select: { autonomyLevel: true } });
    if (business?.autonomyLevel === 'autopilot' && (await withinLimits())) {
      return { kind: 'run', selfApproved: false, autopilot: true };
    }
  }
  return { kind: 'approval' };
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
