import { describe, expect, it } from 'vitest';
import { createPrismaClient } from './client.js';
import { buildModelRegistry } from './datamodel.js';

describe('buildModelRegistry', () => {
  it("reads Prisma's runtime data model (pins the internal shape the tenant client relies on)", async () => {
    // No connection is opened: the client connects lazily.
    const prisma = createPrismaClient({ connectionString: 'postgresql://u:p@127.0.0.1:1/none' });
    const runtimeDataModel = (prisma as unknown as { _runtimeDataModel?: unknown })
      ._runtimeDataModel;
    const registry = buildModelRegistry(runtimeDataModel);

    expect(registry.get('Business')).toMatchObject({ kind: 'root', tenantField: 'id' });
    expect(registry.get('BusinessSetting')).toMatchObject({
      kind: 'business',
      tenantField: 'businessId',
    });
    expect(registry.get('FeatureFlag')?.kind).toBe('business');
    expect(registry.get('PlatformSetting')).toMatchObject({
      kind: 'global',
      tenantField: undefined,
    });
    expect(registry.get('Business')?.fields.get('settings')).toEqual({
      name: 'settings',
      kind: 'object',
      type: 'BusinessSetting',
    });
    expect(registry.get('BusinessSetting')?.fields.get('value')?.type).toBe('Json');
    await prisma.$disconnect();
  });

  it.each([
    ['undefined', undefined],
    ['no models', {}],
    ['fields not an array', { models: { Business: { fields: {} } } }],
    ['field without kind', { models: { Business: { fields: [{ name: 'id', type: 'String' }] } } }],
    ['no Business model', { models: { Other: { fields: [] } } }],
  ])('fails closed on an unexpected shape: %s', (_name, input) => {
    expect(() => buildModelRegistry(input)).toThrow(/unexpected shape/);
  });
});
