/**
 * `pnpm ai:resume`: turns AI back on after it was paused because OpenAI refused our account (no
 * credit, spend limit, invalid or revoked key: V1 plan 9.8). Fix the cause first (top up, raise the
 * limit, set a new OPENAI_API_KEY and restart the worker), then run this. It:
 * 1. removes the platform setting `ai.paused`, and
 * 2. resumes the `ai` queue, so the jobs that waited run.
 *
 * `pnpm ai:resume --status` only prints whether AI is paused.
 */
import { PLATFORM_SETTING } from '@marketing-os/ai';
import { loadConfig } from '@marketing-os/core';
import { createDatabase } from '@marketing-os/db';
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
  }
} finally {
  await queues.close();
  await database.close();
}
