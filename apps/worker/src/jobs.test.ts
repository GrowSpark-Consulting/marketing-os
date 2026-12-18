import type { Ai } from '@marketing-os/ai';
import type { BrainMemoryStore } from '@marketing-os/db';
import type { SafeFetcher } from '@marketing-os/core/fetch';
import { createLogEmailSender, createLogger } from '@marketing-os/core';
import { definitionsByName } from '@marketing-os/queue';
import { describe, expect, it } from 'vitest';
import { jobDefinitions } from './jobs.js';

describe('worker job definitions', () => {
  const definitions = jobDefinitions({
    email: createLogEmailSender({ logger: createLogger({ level: 'silent' }), appEnv: 'local' }),
    webAppUrl: 'http://localhost:3000',
    ai: {} as Ai,
    brainMemory: {} as BrainMemoryStore,
    fetcher: {} as SafeFetcher,
  });

  it('registers every job once, on a known queue', () => {
    const byName = definitionsByName(definitions);
    expect([...byName.keys()]).toEqual([
      'email.invitation',
      'ai.test',
      'email.alert',
      'test.broadcast',
      'approvals.expire',
      'brain.changed',
      'brain.website_scan',
      'brain.draft',
    ]);
    for (const definition of definitions) {
      expect(['default', 'ai']).toContain(definition.type.queue);
    }
  });
});
