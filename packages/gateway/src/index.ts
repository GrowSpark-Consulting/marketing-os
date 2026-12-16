/**
 * @marketing-os/gateway (Week 1 plan day 6; DEV-A plan section 0 item 5): the shared activity,
 * approval and notification services and the action gateway that every important action takes from
 * Week 2: checked, approved when needed (V1 plan 9.7), queued and logged.
 */
export {
  aiEventRecorder,
  vaultChangeRecorder,
  type AiEventFollowUp,
  type VaultChange,
} from './events.js';
export {
  EMAIL_ALERTS,
  EMAIL_ALERTS_SETTING,
  emailAlertHandler,
  emailAlertJob,
  type EmailAlert,
  type EmailAlertDependencies,
  type EmailAlertResult,
} from './jobs/email-alert.js';
export { asSystem, asSystemIn } from './system-context.js';
