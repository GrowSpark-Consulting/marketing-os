/** The jobs of deleting a business (D36). They are the ones that run while it is locked. */
import { jobPayloadBaseSchema, jobType } from '@marketing-os/queue';
import { z } from 'zod';

/** Cuts the business off from the outside: ads paused, connections gone, secrets destroyed. */
export const businessDeletionStopJob = jobType({
  name: 'business.deletion_stop',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema,
});

/** Removes everything, once the grace period is over. */
export const businessEraseJob = jobType({
  name: 'business.erase',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema,
});

/** Tells the Owners. The email that it is done is sent by `business.erase` itself: afterwards there is no business. */
export const businessDeletionEmailJob = jobType({
  name: 'business.deletion_email',
  queue: 'default',
  actor: 'system',
  whileLocked: true,
  schema: jobPayloadBaseSchema.extend({ about: z.enum(['scheduled', 'cancelled', 'not_paused']) }),
});
