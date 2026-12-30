/**
 * `pnpm events:failed --business <business ID>` (D43): what became of the events of that business in the last 30 days, per
 * event type and consumer, and the deliveries that were given up, parked or got stuck. With `--retry` those go back in line
 * for the worker. Also how fast new leads got their first instant reply (D44). Shows IDs, counts and error codes only.
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext, loadConfig } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { asSystemIn, leadReplyTimes } from '@marketing-os/gateway';
import { eventCounts, failedDeliveries, retryFailedDeliveries } from '@marketing-os/queue';

const DAYS = 30;
const LIMIT = 100;
const args = process.argv.slice(2);
const businessId = args.includes('--business') ? (args[args.indexOf('--business') + 1] ?? '') : '';
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(businessId)) {
  process.stderr.write('Use: pnpm events:failed --business <business ID> [--retry]\n');
  process.exit(1);
}

const print = (line: string) => process.stdout.write(`${line}\n`);
const database = createDatabase({ connectionString: loadConfig().databaseUrl });
try {
  await asSystemIn(database, businessId, `events-failed-${randomUUIDv7()}`, async () => {
    const business = await getContext().db.business.findFirst({ select: { name: true } });
    if (business === null) throw new Error('There is no business with this ID.');
    print(`${business.name}, last ${String(DAYS)} days:`);
    const since = new Date(Date.now() - DAYS * 24 * 60 * 60 * 1000);
    for (const c of await eventCounts(since)) {
      print(
        `  ${c.eventType} → ${c.consumer}: ${String(c.delivered)} delivered, ${String(c.retried)} tried again, ` +
          `${String(c.dead)} given up, ${String(c.parked)} parked, ${String(c.waiting)} waiting`,
      );
    }
    const times = await leadReplyTimes(since);
    const median = times.medianMs === null ? '-' : `${String(Math.round(times.medianMs / 1000))} s`;
    print(
      `  instant replies: ${String(times.answered)} leads answered, ${String(times.inTime)} within a minute ` +
        `(median ${median}), ${String(times.skipped)} not possible`,
    );
    const failed = await failedDeliveries(LIMIT);
    for (const { createdAt, eventType, consumer, state, attempts, lastError, id } of failed) {
      print(
        `${createdAt.toISOString()}  ${eventType} → ${consumer}  ${state}  ${String(attempts)} tries  ` +
          `${lastError ?? 'no error'}  ${id}`,
      );
    }
    print(`${String(failed.length)} not delivered${failed.length === LIMIT ? ' or more' : ''}.`);
    if (args.includes('--retry')) {
      print(`${String(await retryFailedDeliveries(LIMIT))} back in line.`);
    }
  });
} finally {
  await database.close();
}
