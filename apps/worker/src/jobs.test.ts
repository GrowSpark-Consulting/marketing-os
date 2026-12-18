import type { Ai } from '@marketing-os/ai';
import type { BrainMemoryStore } from '@marketing-os/db';
import { createLogEmailSender, createLogger } from '@marketing-os/core';
import { definitionsByName } from '@marketing-os/queue';
import type { Storage } from '@marketing-os/storage';
import { describe, expect, it } from 'vitest';
import { jobDefinitions } from './jobs.js';

describe('worker job definitions', () => {
  const definitions = jobDefinitions({
    email: createLogEmailSender({ logger: createLogger({ level: 'silent' }), appEnv: 'local' }),
    webAppUrl: 'http://localhost:3000',
    ai: {} as Ai,
    brainMemory: {} as BrainMemoryStore,
    storage: {} as Storage,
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
      'media.process',
    ]);
    for (const definition of definitions) {
      expect(['default', 'ai']).toContain(definition.type.queue);
    }
  });
});
