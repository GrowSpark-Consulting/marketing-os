/**
 * The platform store: reads of the global AI and platform tables (docs/global-tables.md), which the
 * tenant client cannot reach. INTERNAL raw-client code in packages/db, like the identity store.
 *
 * - listAiTasks: every AI task with its tier, credits and default model (ai_feature_tiers joined with
 *   ai_model_defaults). Model names and credits are data (CLAUDE.md rule 7).
 * - getSetting: one platform_settings value.
 * - listActionPolicies: what needs an approval (action_policies, D39). `rules` is unparsed JSON: the reader checks it.
 * - setSetting / deleteSetting: only the keys in WRITABLE_PLATFORM_SETTINGS (the AI pause flag,
 *   V1 plan 9.8). Everything else in platform_settings changes through migrations or the team.
 *
 * Nothing here reads business-owned data.
 */
import type { PrismaClient } from './client.js';
import type { AiCapability, AiTier, Prisma } from './generated/prisma/client.js';

export interface AiTaskConfig {
  task: string;
  label: string;
  tier: AiTier;
  creditsPerUnit: number;
  unit: string;
  maxUnits: number;
  showsHeavyNotice: boolean;
  revenueCritical: boolean;
  capability: AiCapability;
  provider: string;
  model: string;
}

export interface ActionPolicyRow {
  actionType: string;
  label: string;
  group: string;
  recentLogin: boolean;
  /** policyRulesSchema of packages/contracts, not checked here. */
  rules: unknown;
}

/** Platform settings code may write at run time. */
export const WRITABLE_PLATFORM_SETTINGS = ['ai.paused'] as const;
export type WritablePlatformSetting = (typeof WRITABLE_PLATFORM_SETTINGS)[number];

export interface PlatformStore {
  /** Tasks that have both a tier and a default model, by task name. */
  listAiTasks(): Promise<AiTaskConfig[]>;
  /** Every rule, in the order of the screen. */
  listActionPolicies(): Promise<ActionPolicyRow[]>;
  /** The JSON value of a platform setting, or undefined. */
  getSetting(key: string): Promise<unknown>;
  setSetting(key: WritablePlatformSetting, value: Prisma.InputJsonValue): Promise<void>;
  deleteSetting(key: WritablePlatformSetting): Promise<void>;
}

function assertWritable(key: string): void {
  if (!(WRITABLE_PLATFORM_SETTINGS as readonly string[]).includes(key)) {
    throw new Error(`Platform setting "${key}" cannot be written at run time.`);
  }
}

export function createPlatformStore(prisma: PrismaClient): PlatformStore {
  return {
    async listAiTasks() {
      const [tiers, defaults] = await Promise.all([
        prisma.aiFeatureTier.findMany({ orderBy: { task: 'asc' } }),
        prisma.aiModelDefault.findMany(),
      ]);
      const models = new Map(defaults.map((d) => [d.task, d]));
      return tiers.flatMap((tier) => {
        const model = models.get(tier.task);
        if (model === undefined) return [];
        return [
          {
            task: tier.task,
            label: tier.label,
            tier: tier.tier,
            creditsPerUnit: tier.creditsPerUnit,
            unit: tier.unit,
            maxUnits: tier.maxUnits,
            showsHeavyNotice: tier.showsHeavyNotice,
            revenueCritical: tier.revenueCritical,
            capability: model.capability,
            provider: model.provider,
            model: model.model,
          },
        ];
      });
    },

    listActionPolicies: () =>
      prisma.actionPolicy.findMany({
        orderBy: { position: 'asc' },
        select: { actionType: true, label: true, group: true, recentLogin: true, rules: true },
      }),

    async getSetting(key) {
      const row = await prisma.platformSetting.findUnique({
        where: { key },
        select: { value: true },
      });
      return row === null ? undefined : row.value;
    },

    async setSetting(key, value) {
      assertWritable(key);
      await prisma.platformSetting.upsert({
        where: { key },
        create: { key, value },
        update: { value },
      });
    },

    async deleteSetting(key) {
      assertWritable(key);
      await prisma.platformSetting.deleteMany({ where: { key } });
    },
  };
}
