/**
 * The rules of V1 plan 9.7 as data (D39): `action_policies`, one row per kind of action. This file reads them; policy.ts
 * applies them together with the floors that no row can lower.
 *
 * An action without a row (a new one, a test) follows the class it was defined with: approval-class actions follow the
 * standard approval rule, the others run. The same when a row cannot be read, so a broken row never opens anything.
 */
import {
  actionPolicySchema,
  policyRulesSchema,
  type ActionPolicy,
  type AutonomyLevelName,
  type PolicyActor,
  type PolicyOutcome,
  type PolicyRules,
} from '@marketing-os/contracts';
import type { PlatformStore } from '@marketing-os/db';
import type { ActionDefinition } from './actions.js';

/** Where the rules and the platform's own settings come from: `database.platform`. */
export type PolicySource = Pick<PlatformStore, 'listActionPolicies' | 'getSetting'>;

const same = (level: Record<PolicyActor, PolicyOutcome>): PolicyRules => ({
  manual: level,
  assist: level,
  autopilot: level,
});
const RUNS = same({ owner: 'runs', admin: 'runs', editor: 'runs', ai: 'runs', system: 'runs' });
const ASKS = {
  owner: 'runs',
  admin: 'runs',
  editor: 'approval',
  ai: 'approval',
  system: 'approval',
} as const;
const STANDARD_APPROVAL: PolicyRules = {
  ...same(ASKS),
  autopilot: { ...ASKS, ai: 'within_limits' },
};

export interface AppliedPolicy {
  recentLogin: boolean;
  rules: PolicyRules;
}

export async function policyOf(
  source: PolicySource,
  action: Pick<ActionDefinition, 'type' | 'needsApproval'>,
): Promise<AppliedPolicy> {
  const row = (await source.listActionPolicies()).find((r) => r.actionType === action.type);
  const rules = policyRulesSchema.safeParse(row?.rules);
  return {
    recentLogin: row?.recentLogin ?? false,
    rules: rules.success ? rules.data : action.needsApproval ? STANDARD_APPROVAL : RUNS,
  };
}

export const outcomeOf = (policy: AppliedPolicy, level: AutonomyLevelName, actor: PolicyActor) =>
  policy.rules[level][actor];

/** For the "what needs approval" screen. A row that cannot be read is left out. */
export async function listPolicies(source: PolicySource): Promise<ActionPolicy[]> {
  return (await source.listActionPolicies()).flatMap((row) => {
    const parsed = actionPolicySchema.safeParse(row);
    return parsed.success ? [parsed.data] : [];
  });
}
