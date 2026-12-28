-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "frequency_last_7_days" DECIMAL(9,4),
ADD COLUMN     "frequency_until" DATE;

-- CreateTable
CREATE TABLE "meta_metric_explanations" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "metric" VARCHAR(40) NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "period_from" DATE NOT NULL,
    "period_to" DATE NOT NULL,
    "explanation" VARCHAR(2000) NOT NULL,
    "next_steps" TEXT[],
    "explained_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_metric_explanations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "meta_metric_explanations_business_id_explained_at_idx" ON "meta_metric_explanations"("business_id", "explained_at");

-- CreateIndex
CREATE UNIQUE INDEX "meta_metric_explanations_business_id_metric_currency_period_key" ON "meta_metric_explanations"("business_id", "metric", "currency", "period_from", "period_to");

-- CreateIndex
CREATE INDEX "ad_metrics_daily_business_id_level_date_idx" ON "ad_metrics_daily"("business_id", "level", "date");

-- AddForeignKey
ALTER TABLE "meta_metric_explanations" ADD CONSTRAINT "meta_metric_explanations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written (D31): what Prisma cannot express, and data (CLAUDE.md rule 7).
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_frequency_check"
  CHECK (("frequency_last_7_days" IS NULL) = ("frequency_until" IS NULL) AND "frequency_last_7_days" >= 0);
ALTER TABLE "meta_metric_explanations" ADD CONSTRAINT "meta_metric_explanations_period_check"
  CHECK ("period_from" <= "period_to");

-- "Explain" on the dashboard: a medium AI task (no cost notice).
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2bc43-ba81-714d-9382-653e6755f1b0', 'meta.dashboard_explain', 'Explain a number', 'medium', 10, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;
INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2bc43-ba85-71a4-9899-ec45137bc422', 'meta.dashboard_explain', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;

-- When people have seen an ad too often: new businesses get the platform's default, the others the same row
-- (as day 20's migration).
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2bc43-ba85-7cbc-98a3-4f85e6cd3804', 'business.default_settings',
   '{"ads.fatigue_warning": {"frequencyAbove": 3, "ctrDropPercent": 20}}')
ON CONFLICT ("key") DO UPDATE
  SET "value" = EXCLUDED."value" || "platform_settings"."value", "updated_at" = CURRENT_TIMESTAMP
  WHERE jsonb_typeof("platform_settings"."value") = 'object';
INSERT INTO "business_settings" ("id", "business_id", "key", "value")
SELECT
  encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid,
  b."id", 'ads.fatigue_warning', '{"frequencyAbove": 3, "ctrDropPercent": 20}'::jsonb
FROM "businesses" b
ON CONFLICT ("business_id", "key") DO NOTHING;
