/**
 * Test set-up shared by the packages that test on top of the AI layer (`@marketing-os/ai/testing`).
 * Never imported by code that runs in production.
 *
 * The pause flag (`ai.paused`) is one row for the whole deployment, so it cannot be isolated by
 * business: a test file that pauses AI would pause it for every test file running at the same time,
 * and one that clears it would un-pause them. So no test reads or writes the real row: each AI layer
 * under test gets its own flag in memory. That the real row is saved, read and deleted is tested once,
 * in a rolled-back transaction (packages/db platform.integration.test.ts).
 */
import { PLATFORM_SETTING, type AiDatabase } from './ai.js';

/**
 * `database` with a private pause flag; everything else (tasks, tiers, other settings, usage) is the
 * real database. `paused`: the flag's first value, e.g. `{ since: '…' }` for an AI layer that starts
 * paused.
 */
export function withPrivateAiPause(database: AiDatabase, paused?: unknown): AiDatabase {
  let flag = paused;
  const isPauseFlag = (key: string) => key === PLATFORM_SETTING.paused;
  return {
    aiUsage: database.aiUsage,
    platform: {
      ...database.platform,
      getSetting: (key) =>
        isPauseFlag(key) ? Promise.resolve(flag) : database.platform.getSetting(key),
      setSetting: (key, value) => {
        if (!isPauseFlag(key)) return database.platform.setSetting(key, value);
        flag = value;
        return Promise.resolve();
      },
      deleteSetting: (key) => {
        if (!isPauseFlag(key)) return database.platform.deleteSetting(key);
        flag = undefined;
        return Promise.resolve();
      },
    },
  };
}
