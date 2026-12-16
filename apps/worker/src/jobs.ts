/**
 * Every job the worker runs, with its dependencies. A job type without a definition here is never
 * processed (its jobs fail as `unknown_job`), so add the definition with the type.
 */
import { invitationEmailHandler, type InvitationEmailDependencies } from '@marketing-os/queue';

export type WorkerDependencies = InvitationEmailDependencies;

export function jobDefinitions(deps: WorkerDependencies) {
  return [invitationEmailHandler({ email: deps.email, webAppUrl: deps.webAppUrl })];
}
