-- Day 12 (generated, then edited by hand): contact import and export (Week 2 plan day 12; D19, D24).
-- Delete rules in a-contact-io.prisma. The CHECKs and the AI task rows below are hand-written.

-- CreateEnum
CREATE TYPE "contact_import_status" AS ENUM ('uploading', 'reading', 'preview_ready', 'importing', 'completed', 'failed', 'cancelled');

-- CreateEnum
CREATE TYPE "contact_import_match_rule" AS ENUM ('fill_empty', 'skip', 'create_duplicate');

-- CreateEnum
CREATE TYPE "contact_export_status" AS ENUM ('queued', 'running', 'completed', 'failed');

-- CreateTable
CREATE TABLE "contact_imports" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "file_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "status" "contact_import_status" NOT NULL DEFAULT 'uploading',
    "failure_reason" VARCHAR(40),
    "preview" JSONB,
    "header_row_index" INTEGER,
    "ai_mapping_allowed" BOOLEAN NOT NULL DEFAULT false,
    "mapping" JSONB,
    "consent" JSONB,
    "match_rule" "contact_import_match_rule",
    "import_tag_name" VARCHAR(50),
    "import_tag_id" UUID,
    "total_rows" INTEGER NOT NULL DEFAULT 0,
    "processed_rows" INTEGER NOT NULL DEFAULT 0,
    "created_count" INTEGER NOT NULL DEFAULT 0,
    "updated_count" INTEGER NOT NULL DEFAULT 0,
    "skipped_count" INTEGER NOT NULL DEFAULT 0,
    "duplicate_count" INTEGER NOT NULL DEFAULT 0,
    "failed_count" INTEGER NOT NULL DEFAULT 0,
    "note_count" INTEGER NOT NULL DEFAULT 0,
    "error_report_key" VARCHAR(500),
    "job_id" VARCHAR(200),
    "cancel_requested_at" TIMESTAMPTZ(3),
    "created_by_user_id" UUID,
    "started_at" TIMESTAMPTZ(3),
    "finished_at" TIMESTAMPTZ(3),
    "files_deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_imports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_import_issues" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "import_id" UUID NOT NULL,
    "row_number" INTEGER NOT NULL,
    "column" VARCHAR(200),
    "value" VARCHAR(200),
    "code" VARCHAR(40) NOT NULL,
    "row_failed" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_import_issues_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contact_exports" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "filters" JSONB NOT NULL,
    "status" "contact_export_status" NOT NULL DEFAULT 'queued',
    "failure_reason" VARCHAR(40),
    "row_count" INTEGER,
    "file_name" VARCHAR(255),
    "storage_key" VARCHAR(500),
    "file_expires_at" TIMESTAMPTZ(3),
    "file_deleted_at" TIMESTAMPTZ(3),
    "job_id" VARCHAR(200),
    "created_by_user_id" UUID,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contact_exports_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "contact_imports_business_id_id_key" ON "contact_imports"("business_id", "id");

-- CreateIndex
CREATE INDEX "contact_import_issues_business_id_import_id_row_number_idx" ON "contact_import_issues"("business_id", "import_id", "row_number");

-- CreateIndex
CREATE UNIQUE INDEX "contact_exports_business_id_id_key" ON "contact_exports"("business_id", "id");

-- AddForeignKey
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_import_issues" ADD CONSTRAINT "contact_import_issues_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_import_issues" ADD CONSTRAINT "contact_import_issues_business_id_import_id_fkey" FOREIGN KEY ("business_id", "import_id") REFERENCES "contact_imports"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "contact_exports" ADD CONSTRAINT "contact_exports_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Counts never go negative, and the resume point never passes the rows in the file.
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_counts_check"
  CHECK ("total_rows" >= 0 AND "processed_rows" >= 0 AND "processed_rows" <= "total_rows"
    AND "created_count" >= 0 AND "updated_count" >= 0 AND "skipped_count" >= 0
    AND "duplicate_count" >= 0 AND "failed_count" >= 0 AND "note_count" >= 0
    AND "size_bytes" > 0);
-- A failure reason exactly when failed.
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_failure_reason_check"
  CHECK (("status" = 'failed') = ("failure_reason" IS NOT NULL));
-- JSON shapes: the mapping is an array, the consent and the preview are objects.
ALTER TABLE "contact_imports" ADD CONSTRAINT "contact_imports_json_check"
  CHECK (("mapping" IS NULL OR jsonb_typeof("mapping") = 'array')
    AND ("consent" IS NULL OR jsonb_typeof("consent") = 'object')
    AND ("preview" IS NULL OR jsonb_typeof("preview") = 'object'));
ALTER TABLE "contact_import_issues" ADD CONSTRAINT "contact_import_issues_row_check"
  CHECK ("row_number" > 0);
ALTER TABLE "contact_exports" ADD CONSTRAINT "contact_exports_check"
  CHECK (jsonb_typeof("filters") = 'object'
    AND ("row_count" IS NULL OR "row_count" >= 0)
    AND (("status" = 'failed') = ("failure_reason" IS NOT NULL)));

-- AI task of day 12 (data, CLAUDE.md rule 7; D24): column mapping suggestions for an import, for the
-- columns the header and value rules could not place, from the headers and at most 5 sample rows.
-- Light, never a cost notice; when it cannot run, the rules alone answer.
INSERT INTO "ai_feature_tiers" ("id", "task", "label", "tier", "credits_per_unit", "unit", "max_units", "shows_heavy_notice", "revenue_critical") VALUES
  ('01a2b0e5-6a00-7c4e-9a51-3f6b2d8e1a01', 'contacts.import_mapping', 'Contact import column suggestions', 'light', 1, 'request', 1, false, false)
ON CONFLICT ("task") DO NOTHING;

INSERT INTO "ai_model_defaults" ("id", "task", "capability", "provider", "model") VALUES
  ('01a2b0e5-6a00-7d1f-8b62-4c7e3f9a2b02', 'contacts.import_mapping', 'text', 'openai', 'gpt-6.2-sol')
ON CONFLICT ("task") DO NOTHING;
