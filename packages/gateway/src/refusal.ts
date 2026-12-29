/** Why the gateway refused an action (`action.refused` metadata.refusal). */
export type Refusal =
  | 'unknown_action'
  | 'invalid_input'
  | 'ai_reason_required'
  | 'ai_owner_action'
  /** Week 6: an Owner paused the AI of this business (D41). */
  | 'ai_paused_by_owner'
  | 'no_member'
  | 'role_not_allowed'
  /** Week 5: an Owner's action without a recent sign-in. */
  | 'reauth_required'
  | 'consent'
  | 'check_failed'
  /** Day 18: past the ad account's monthly spend limit, or no limit set (D27). */
  | 'spend_guardrail';

/** An error the gateway refuses with, carrying the refusal code for the activity log. */
export class GatewayRefusal extends Error {
  readonly refusal: Refusal;
  readonly error: Error;
  constructor(code: Refusal, error: Error) {
    super(code);
    this.name = 'GatewayRefusal';
    this.refusal = code;
    this.error = error;
  }
}

export function refusal(code: Refusal, error: Error): GatewayRefusal {
  return new GatewayRefusal(code, error);
}
