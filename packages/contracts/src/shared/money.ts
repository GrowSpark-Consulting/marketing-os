/**
 * Small value types shared by several contracts (CLAUDE.md rules 15 and 16, "API conventions").
 */
import { z } from 'zod';
import { currencySchema } from './accounts.js';

/**
 * Money: an integer in minor units plus an ISO 4217 code, never a float (CLAUDE.md rule 16).
 * `{ amountMinor: 150000, currency: 'INR' }` is Rs 1,500.00. Never negative in V1.
 */
export const moneySchema = z.strictObject({
  amountMinor: z.int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  currency: currencySchema,
});
export type Money = z.infer<typeof moneySchema>;

/**
 * A calendar date `YYYY-MM-DD` with no time and no time zone, read in the business's timezone
 * (offer start and end, custom date fields, "created from/to" filters).
 */
export const calendarDateSchema = z.iso.date();
export type CalendarDate = z.infer<typeof calendarDateSchema>;
