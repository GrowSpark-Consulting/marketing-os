-- CreateEnum
CREATE TYPE "brain_scan_state" AS ENUM ('queued', 'running', 'completed', 'failed');

-- CreateEnum
CREATE TYPE "brain_brochure_status" AS ENUM ('uploading', 'extracting', 'ready', 'failed');

-- CreateEnum
CREATE TYPE "brain_found_confidence" AS ENUM ('high', 'low');

-- CreateTable
CREATE TABLE "brain_website_scans" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "url" VARCHAR(2048) NOT NULL,
    "state" "brain_scan_state" NOT NULL DEFAULT 'queued',
    "failure_reason" VARCHAR(40),
    "job_id" VARCHAR(200),
    "created_by_user_id" UUID,
    "finished_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_website_scans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_brochures" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "status" "brain_brochure_status" NOT NULL DEFAULT 'uploading',
    "failure_reason" VARCHAR(40),
    "job_id" VARCHAR(200),
    "created_by_user_id" UUID,
    "finished_at" TIMESTAMPTZ(3),
    "confirmed_at" TIMESTAMPTZ(3),
    "confirmed_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_brochures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_sources" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "scan_id" UUID,
    "brochure_id" UUID,
    "url" VARCHAR(2048),
    "title" VARCHAR(300),
    "content" TEXT NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_sources_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_found_items" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "scan_id" UUID,
    "brochure_id" UUID,
    "group_id" VARCHAR(20) NOT NULL,
    "target_type" VARCHAR(10) NOT NULL,
    "target_key" VARCHAR(64) NOT NULL,
    "label" VARCHAR(100) NOT NULL,
    "value" JSONB NOT NULL,
    "confidence" "brain_found_confidence" NOT NULL,
    "source_url" VARCHAR(2048),
    "position" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_found_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_field_writes" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "field_key" VARCHAR(64) NOT NULL,
    "job_id" VARCHAR(200) NOT NULL,
    "instruction" VARCHAR(200),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_by_user_id" UUID,
    "released_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_field_writes_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "brain_website_scans_business_id_id_key" ON "brain_website_scans"("business_id", "id");

-- CreateIndex
CREATE INDEX "brain_brochures_business_id_status_created_at_idx" ON "brain_brochures"("business_id", "status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "brain_brochures_business_id_id_key" ON "brain_brochures"("business_id", "id");

-- CreateIndex
CREATE INDEX "brain_sources_business_id_scan_id_position_idx" ON "brain_sources"("business_id", "scan_id", "position");

-- CreateIndex
CREATE INDEX "brain_sources_business_id_brochure_id_position_idx" ON "brain_sources"("business_id", "brochure_id", "position");

-- CreateIndex
CREATE INDEX "brain_found_items_business_id_scan_id_position_idx" ON "brain_found_items"("business_id", "scan_id", "position");

-- CreateIndex
CREATE INDEX "brain_found_items_business_id_brochure_id_position_idx" ON "brain_found_items"("business_id", "brochure_id", "position");

-- CreateIndex
CREATE INDEX "brain_field_writes_business_id_field_key_active_idx" ON "brain_field_writes"("business_id", "field_key", "active");

-- CreateIndex
CREATE INDEX "brain_field_writes_business_id_job_id_idx" ON "brain_field_writes"("business_id", "job_id");

-- AddForeignKey
ALTER TABLE "brain_website_scans" ADD CONSTRAINT "brain_website_scans_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_brochures" ADD CONSTRAINT "brain_brochures_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_sources" ADD CONSTRAINT "brain_sources_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_sources" ADD CONSTRAINT "brain_sources_business_id_scan_id_fkey" FOREIGN KEY ("business_id", "scan_id") REFERENCES "brain_website_scans"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_sources" ADD CONSTRAINT "brain_sources_business_id_brochure_id_fkey" FOREIGN KEY ("business_id", "brochure_id") REFERENCES "brain_brochures"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_found_items" ADD CONSTRAINT "brain_found_items_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_found_items" ADD CONSTRAINT "brain_found_items_business_id_scan_id_fkey" FOREIGN KEY ("business_id", "scan_id") REFERENCES "brain_website_scans"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_found_items" ADD CONSTRAINT "brain_found_items_business_id_brochure_id_fkey" FOREIGN KEY ("business_id", "brochure_id") REFERENCES "brain_brochures"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_field_writes" ADD CONSTRAINT "brain_field_writes_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written below: checks and an index Prisma cannot describe, and the day 9 AI tasks.

-- Source text and found items belong to exactly one scan or one brochure.
ALTER TABLE "brain_sources" ADD CONSTRAINT "brain_sources_one_parent"
  CHECK (("scan_id" IS NULL) <> ("brochure_id" IS NULL));
ALTER TABLE "brain_found_items" ADD CONSTRAINT "brain_found_items_one_parent"
  CHECK (("scan_id" IS NULL) <> ("brochure_id" IS NULL));
ALTER TABLE "brain_found_items" ADD CONSTRAINT "brain_found_items_target_type"
  CHECK ("target_type" IN ('field', 'item'));
ALTER TABLE "brain_brochures" ADD CONSTRAINT "brain_brochures_size_check"
  CHECK ("size_bytes" > 0);
-- A failure reason only on a failed scan or brochure, and always on one.
ALTER TABLE "brain_website_scans" ADD CONSTRAINT "brain_website_scans_failure_check"
  CHECK (("state" = 'failed') = ("failure_reason" IS NOT NULL));
ALTER TABLE "brain_brochures" ADD CONSTRAINT "brain_brochures_failure_check"
  CHECK (("status" = 'failed') = ("failure_reason" IS NOT NULL));
-- Write with AI: at most one active write per field (D17 item 7).
CREATE UNIQUE INDEX "brain_field_writes_one_active_per_field"
  ON "brain_field_writes" ("business_id", "field_key") WHERE "active";

-- AI tasks of day 9 (data, CLAUDE.md rule 7). Write with AI is light; the website scan and the
-- brochure extraction are medium and never show a cost notice (Week 2 plan day 9).
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a288cb-4b5a-7bd5-8781-e8fba0ec7f95', 'brain.write', 'Write with AI', 'light', 1, 'request', 1, false, false),
  ('01a288cb-4b5a-746d-8e79-95bb8cdcd0ec', 'brain.scan', 'Website scan', 'medium', 10, 'request', 1, false, false),
  ('01a288cb-4b5a-7026-a592-1cfec57efceb', 'brain.extract', 'Brochure reading', 'medium', 10, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a288cb-4b5a-7cc0-9aba-e0005952708a', 'brain.write', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a288cb-4b5a-7650-badf-aaa456a73104', 'brain.scan', 'text', 'openai', 'gpt-6.2-sol'),
  ('01a288cb-4b5a-7396-b7dd-f1315accf540', 'brain.extract', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
