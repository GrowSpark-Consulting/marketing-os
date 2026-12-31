-- CreateEnum
CREATE TYPE "site_kind" AS ENUM ('website', 'landing');

-- CreateEnum
CREATE TYPE "site_publish_state" AS ENUM ('idle', 'queued', 'waiting_approval', 'failed');

-- CreateEnum
CREATE TYPE "page_kind" AS ENUM ('page', 'landing', 'campaign');

-- CreateEnum
CREATE TYPE "site_version_kind" AS ENUM ('publish', 'rollback');

-- CreateEnum
CREATE TYPE "site_generation_state" AS ENUM ('queued', 'planning', 'writing', 'done', 'failed');

-- CreateEnum
CREATE TYPE "domain_mode" AS ENUM ('full_site', 'folder_proxy', 'folder_rewrite', 'subdomain');

-- CreateEnum
CREATE TYPE "domain_verification_state" AS ENUM ('pending', 'verified', 'failed');

-- CreateEnum
CREATE TYPE "domain_ssl_state" AS ENUM ('pending', 'issued', 'failed');

-- CreateEnum
CREATE TYPE "domain_live_state" AS ENUM ('not_live', 'waiting_approval', 'going_live', 'live');

-- CreateEnum
CREATE TYPE "form_submission_outcome" AS ENUM ('created', 'matched', 'no_contact', 'spam');

-- CreateTable
CREATE TABLE "sites" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "kind" "site_kind" NOT NULL DEFAULT 'website',
    "slug" VARCHAR(40) NOT NULL,
    "theme" JSONB NOT NULL,
    "meta_pixel_id" VARCHAR(20),
    "ga4_id" VARCHAR(24),
    "whatsapp_number" VARCHAR(16),
    "whatsapp_message" VARCHAR(300) NOT NULL DEFAULT '',
    "draft_version" INTEGER NOT NULL DEFAULT 1,
    "publish_state" "site_publish_state" NOT NULL DEFAULT 'idle',
    "publish_approval_id" UUID,
    "publish_failure" VARCHAR(300),
    "live_version_id" UUID,
    "created_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_pages" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "path" VARCHAR(200) NOT NULL,
    "title" VARCHAR(80) NOT NULL,
    "kind" "page_kind" NOT NULL DEFAULT 'page',
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "menu_order" INTEGER,
    "seo" JSONB NOT NULL,
    "whatsapp_message" VARCHAR(300),
    "sections" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "section_templates" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "content" JSONB NOT NULL,
    "created_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "section_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_versions" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "kind" "site_version_kind" NOT NULL DEFAULT 'publish',
    "rolled_back_from" INTEGER,
    "draft_version" INTEGER,
    "content_hash" CHAR(64) NOT NULL,
    "snapshot_key" VARCHAR(300) NOT NULL,
    "page_count" INTEGER NOT NULL,
    "forms" JSONB NOT NULL DEFAULT '[]',
    "published_by_kind" VARCHAR(10) NOT NULL,
    "published_by_user_id" UUID,
    "approval_id" UUID,
    "job_id" VARCHAR(100) NOT NULL,
    "published_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_generations" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "state" "site_generation_state" NOT NULL DEFAULT 'queued',
    "pages_planned" INTEGER NOT NULL DEFAULT 0,
    "pages_written" INTEGER NOT NULL DEFAULT 0,
    "sections_left_empty" INTEGER NOT NULL DEFAULT 0,
    "replace_existing" BOOLEAN NOT NULL DEFAULT false,
    "instruction" VARCHAR(500),
    "failure_reason" VARCHAR(300),
    "credits_used" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "requested_by_user_id" UUID,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_generations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "site_domains" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "domain" VARCHAR(253) NOT NULL,
    "mode" "domain_mode" NOT NULL,
    "origin_host" VARCHAR(253),
    "verification" "domain_verification_state" NOT NULL DEFAULT 'pending',
    "ssl" "domain_ssl_state" NOT NULL DEFAULT 'pending',
    "live" "domain_live_state" NOT NULL DEFAULT 'not_live',
    "approval_id" UUID,
    "dns_records" JSONB NOT NULL DEFAULT '[]',
    "pending_mode" "domain_mode",
    "pending_origin_host" VARCHAR(253),
    "last_checked_at" TIMESTAMPTZ(3),
    "live_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "site_domains_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forms" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "name" VARCHAR(100) NOT NULL,
    "fields" JSONB NOT NULL,
    "consent_channels" VARCHAR(20)[] DEFAULT ARRAY[]::VARCHAR(20)[],
    "submit_label" VARCHAR(40) NOT NULL,
    "success_message" VARCHAR(300) NOT NULL,
    "continue_whatsapp_message" VARCHAR(300),
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_submissions" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "submission_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "site_id" UUID NOT NULL,
    "site_version_id" UUID,
    "page_path" VARCHAR(2000) NOT NULL,
    "answers" JSONB NOT NULL,
    "consents" VARCHAR(20)[] DEFAULT ARRAY[]::VARCHAR(20)[],
    "outcome" "form_submission_outcome" NOT NULL,
    "contact_id" UUID,
    "spam_reason" VARCHAR(20),
    "utm" JSONB NOT NULL DEFAULT '{}',
    "ip" VARCHAR(45),
    "user_agent" VARCHAR(500),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "form_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sites_business_id_deleted_at_created_at_idx" ON "sites"("business_id", "deleted_at", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "sites_business_id_id_key" ON "sites"("business_id", "id");

-- CreateIndex
CREATE INDEX "site_pages_business_id_site_id_menu_order_idx" ON "site_pages"("business_id", "site_id", "menu_order");

-- CreateIndex
CREATE UNIQUE INDEX "site_pages_business_id_id_key" ON "site_pages"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_pages_business_id_site_id_path_key" ON "site_pages"("business_id", "site_id", "path");

-- CreateIndex
CREATE INDEX "section_templates_business_id_type_created_at_idx" ON "section_templates"("business_id", "type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "section_templates_business_id_id_key" ON "section_templates"("business_id", "id");

-- CreateIndex
CREATE INDEX "site_versions_business_id_site_id_published_at_idx" ON "site_versions"("business_id", "site_id", "published_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "site_versions_business_id_id_key" ON "site_versions"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_versions_business_id_site_id_number_key" ON "site_versions"("business_id", "site_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "site_versions_business_id_job_id_key" ON "site_versions"("business_id", "job_id");

-- CreateIndex
CREATE INDEX "site_generations_business_id_site_id_started_at_idx" ON "site_generations"("business_id", "site_id", "started_at" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "site_generations_business_id_id_key" ON "site_generations"("business_id", "id");

-- CreateIndex
CREATE INDEX "site_domains_business_id_site_id_idx" ON "site_domains"("business_id", "site_id");

-- CreateIndex
CREATE UNIQUE INDEX "site_domains_business_id_id_key" ON "site_domains"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "site_domains_business_id_domain_key" ON "site_domains"("business_id", "domain");

-- CreateIndex
CREATE INDEX "forms_business_id_deleted_at_created_at_idx" ON "forms"("business_id", "deleted_at", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "forms_business_id_id_key" ON "forms"("business_id", "id");

-- CreateIndex
CREATE INDEX "form_submissions_business_id_form_id_created_at_id_idx" ON "form_submissions"("business_id", "form_id", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "form_submissions_business_id_contact_id_idx" ON "form_submissions"("business_id", "contact_id");

-- CreateIndex
CREATE INDEX "form_submissions_business_id_created_at_idx" ON "form_submissions"("business_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "form_submissions_business_id_id_key" ON "form_submissions"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "form_submissions_business_id_submission_id_key" ON "form_submissions"("business_id", "submission_id");

-- AddForeignKey
ALTER TABLE "sites" ADD CONSTRAINT "sites_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_pages" ADD CONSTRAINT "site_pages_business_id_site_id_fkey" FOREIGN KEY ("business_id", "site_id") REFERENCES "sites"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "section_templates" ADD CONSTRAINT "section_templates_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_versions" ADD CONSTRAINT "site_versions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_versions" ADD CONSTRAINT "site_versions_business_id_site_id_fkey" FOREIGN KEY ("business_id", "site_id") REFERENCES "sites"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_generations" ADD CONSTRAINT "site_generations_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_generations" ADD CONSTRAINT "site_generations_business_id_site_id_fkey" FOREIGN KEY ("business_id", "site_id") REFERENCES "sites"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_domains" ADD CONSTRAINT "site_domains_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "site_domains" ADD CONSTRAINT "site_domains_business_id_site_id_fkey" FOREIGN KEY ("business_id", "site_id") REFERENCES "sites"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "forms" ADD CONSTRAINT "forms_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_business_id_form_id_fkey" FOREIGN KEY ("business_id", "form_id") REFERENCES "forms"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_business_id_site_id_fkey" FOREIGN KEY ("business_id", "site_id") REFERENCES "sites"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

