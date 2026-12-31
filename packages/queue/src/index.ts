/**
 * @marketing-os/queue: background jobs (Week 1 plan day 5). BullMQ queues `default` and `ai`, job
 * types shared by producers and the worker, defineJob/runJob (business check and job context), the
 * outbox (written in the same transaction as the data change) and its relay, and the workers.
 */
export {
  defineJob,
  failureCode,
  JobPostponedError,
  JobRefusedError,
  LOCKED_JOB_DELAY_MS,
  runJob,
  type JobDefinition,
  type JobHandler,
  type JobHandlerArgs,
  type JobRefusal,
  type JobRun,
  type JobRuntime,
} from './define-job.js';
export {
  BACKGROUND_PRIORITY,
  findJobType,
  isValidJobId,
  jobAttempts,
  jobPayloadBaseSchema,
  jobPriority,
  jobType,
  QUEUE_NAMES,
  type JobActor,
  type JobPayloadBase,
  type JobPayloadSchema,
  type JobType,
  type QueueName,
} from './job-type.js';
export { aiTestJob, type AiTestResult } from './jobs/ai-test.js';
export { brainChangedJob } from './jobs/brain-changed.js';
export {
  leadReceivedJob,
  moduleMetricsReportedJob,
  publishLeadReceived,
  publishModuleMetrics,
} from './jobs/domain-events.js';
export {
  defineEventConsumer,
  EVENT_MAX_ATTEMPTS,
  EVENT_RETRY_DELAYS_MS,
  eventDeliverJob,
  eventHandlers,
  type EventConsumer,
  type EventConsumerArgs,
} from './events.js';
export {
  eventCounts,
  failedDeliveries,
  retryFailedDeliveries,
  type EventCounts,
  type FailedDelivery,
} from './event-report.js';
export {
  BROCHURE_UPLOAD_EXPIRY_MS,
  brainBrochureCleanupJob,
  brainBrochureExtractJob,
  brainDraftJob,
  brainWebsiteScanJob,
  brainWriteJob,
  type BrainDraftResult,
  type BrainWriteResult,
} from './jobs/brain-sources.js';
export {
  CONTACT_EXPORT_FILE_KEPT_MS,
  CONTACT_IMPORT_FILES_KEPT_MS,
  CONTACT_IMPORT_UPLOAD_EXPIRY_MS,
  CONTACT_FILE_KEPT_MS,
  contactExportCleanupJob,
  contactFileCleanupJob,
  contactExportRunJob,
  contactImportCleanupJob,
  contactImportPreviewJob,
  contactImportRunJob,
  type ContactImportRunResult,
} from './jobs/contacts-io.js';
export {
  MEDIA_DELETED_FILES_KEPT_MS,
  MEDIA_STUCK_AFTER_MS,
  MEDIA_UPLOAD_EXPIRY_MS,
  mediaCleanupJob,
  mediaProcessJob,
  mediaProcessPayloadSchema,
  type MediaProcessPayload,
} from './jobs/media-process.js';
export {
  domainCheckJob,
  FORM_SUBMISSION_PRIVACY_DAYS,
  formPrivacyCleanupJob,
  siteGenerateJob,
  siteHostsJob,
  siteOfflineJob,
} from './jobs/website.js';
export {
  invitationEmailHandler,
  invitationEmailJob,
  type InvitationEmailDependencies,
  type InvitationEmailResult,
} from './jobs/invitation-email.js';
export {
  enqueueInTransaction,
  outboxRow,
  type EnqueueOptions,
  type OutboxRow,
  type OutboxWriter,
} from './outbox.js';
export {
  queueTaskRun,
  scheduleTask,
  taskRunJobId,
  type ScheduleTaskOptions,
  type ScheduleWriter,
} from './schedule.js';
export {
  ADD_TIMEOUT_MS,
  addJob,
  createQueues,
  DEFAULT_JOB_OPTIONS,
  findJob,
  jobIdFor,
  producerConnection,
  workerConnection,
  type JobSnapshot,
  type JobSnapshotState,
  type QueueConnectionOptions,
  type Queues,
  withTimeout,
} from './queues.js';
export {
  createOutboxRelay,
  enqueueToQueues,
  type OutboxRelay,
  type RelayOptions,
  type RelayTickResult,
} from './relay.js';
export { definitionsByName, startWorkers, type Workers, type WorkersOptions } from './worker.js';
