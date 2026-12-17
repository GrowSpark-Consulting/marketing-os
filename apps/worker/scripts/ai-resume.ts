/**
 * `pnpm ai:resume`: turns AI back on after it was paused because OpenAI refused our account (no
 * credit, spend limit, invalid or revoked key: V1 plan 9.8). Fix the cause first (top up, raise the
 * limit, set a new OPENAI_API_KEY and restart the worker), then run this. It:
 * 1. removes the platform setting `ai.paused`, and
 * 2. resumes the `ai` queue, so the jobs that waited run, and
 * 3. writes `ai.resumed` in the activity log of the business whose AI call caused the pause (day 6).
 *
 * `pnpm ai:resume --status` only prints whether AI is paused.
 */
import { randomUUIDv7 } from 'node:crypto';
import { aiPausedSettingSchema, PLATFORM_SETTING } from '@marketing-os/ai';
import { loadConfig, recordActivity } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
import { asSystemIn } from '@marketing-os/gateway';
import { createQueues } from '@marketing-os/queue';

const statusOnly = process.argv.includes('--status');
const config = loadConfig();
const database = createDatabase({ connectionString: config.databaseUrl });
const queues = createQueues({ redisUrl: config.redisUrl });
try {
  const paused = await database.platform.getSetting(PLATFORM_SETTING.paused);
  const queuePaused = await queues.get('ai').isPaused();
  process.stdout.write(
    `AI paused: ${paused === undefined ? 'no' : JSON.stringify(paused)}; ai queue paused: ${queuePaused ? 'yes' : 'no'}\n`,
  );
  if (!statusOnly) {
    await database.platform.deleteSetting(PLATFORM_SETTING.paused);
    await queues.get('ai').resume();
    process.stdout.write('AI resumed: the pause flag is cleared and the ai queue is running.\n');
    // Day 6: the business whose AI call caused the pause gets "AI resumed" in its activity log.
    const setting = aiPausedSettingSchema.safeParse(paused);
    const businessId = setting.success ? setting.data.businessId : undefined;
    if (businessId !== undefined) {
      await asSystemIn(database, businessId, `ai-resume-${randomUUIDv7()}`, async () => {
        await recordActivity('ai.resumed', null, null, {
          pausedSince: setting.data?.since ?? null,
        });
      });
    }
  }
} finally {
  await queues.close();
  await database.close();
}
