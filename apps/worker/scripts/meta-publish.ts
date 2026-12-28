/**
 * `pnpm meta:publish --business <business ID>`: shows whether campaigns of that business may go to Meta.
 * With `--on` or `--off` it sets the business's switch, the feature flag `meta_publish` (day 19, D29).
 *
 * It is one of two switches. The other is META_PUBLISH_ENABLED in the worker's environment: a campaign
 * goes to Meta only when both are on. Switching off also stops a publish that is under way, before its next
 * step; it does not stop campaigns that already run (pause those in Meta Ads Manager).
 */
import { randomUUIDv7 } from 'node:crypto';
import { getContext, loadConfig, recordActivity } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { asSystemIn, META_PUBLISH_FLAG } from '@marketing-os/gateway';

const args = process.argv.slice(2);
const businessId = args[args.indexOf('--business') + 1];
const on = args.includes('--on');
const off = args.includes('--off');
if (!args.includes('--business') || !/^[0-9a-f-]{36}$/i.test(businessId ?? '') || (on && off)) {
  process.stderr.write('Use: pnpm meta:publish --business <business ID> [--on | --off]\n');
  process.exit(1);
}

const database = createDatabase({ connectionString: loadConfig().databaseUrl });
try {
  await asSystemIn(database, businessId ?? '', `meta-publish-${randomUUIDv7()}`, async () => {
    const context = getContext();
    const business = await context.db.business.findFirst({ select: { name: true } });
    if (business === null) throw new Error('There is no business with this ID.');
    const flag = await context.db.featureFlag.findFirst({ where: { key: META_PUBLISH_FLAG } });
    let enabled = flag?.enabled ?? false;
    if ((on || off) && enabled !== on) {
      enabled = on;
      await context.db.$transaction(async (tx) => {
        if (flag === null) {
          await tx.featureFlag.create({
            data: { businessId: context.requireBusinessId(), key: META_PUBLISH_FLAG, enabled },
          });
        } else {
          await tx.featureFlag.update({ where: { id: flag.id }, data: { enabled } });
        }
        await recordActivity(
          'feature_flag.changed',
          null,
          null,
          { flag: META_PUBLISH_FLAG, enabled },
          tx,
        );
      });
    }
    process.stdout.write(
      `${business.name}: publishing campaigns to Meta is ${enabled ? 'ON' : 'OFF'} for this business. ` +
        'It also needs META_PUBLISH_ENABLED=true on the worker.\n',
    );
  });
} finally {
  await database.close();
}
