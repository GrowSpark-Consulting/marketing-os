-- Day 8 (generated, then edited by hand): the Business Brain and its search memory (D17).

-- pgvector lives in the "extensions" schema, as on Supabase (D8). The init migration created it
-- without a schema, so locally and in CI it sits in "public": move it once. On Supabase it is already
-- in "extensions" and this is a no-op. Our SQL always names the schema (extensions.vector,
-- OPERATOR(extensions.<=>)), so it never depends on search_path.
CREATE SCHEMA IF NOT EXISTS extensions;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace
     WHERE e.extname = 'vector' AND n.nspname <> 'extensions'
  ) THEN
    ALTER EXTENSION vector SET SCHEMA extensions;
  END IF;
END
$$;

-- CreateEnum
CREATE TYPE "brain_source" AS ENUM ('person', 'ai');

-- CreateEnum
CREATE TYPE "brain_draft_status" AS ENUM ('pending', 'accepted', 'rejected', 'superseded');

-- CreateEnum
CREATE TYPE "brain_item_status" AS ENUM ('accepted', 'draft');

-- CreateTable
CREATE TABLE "business_brain" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "schema_version" INTEGER NOT NULL DEFAULT 1,
    "fields" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_brain_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_drafts" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "field_key" VARCHAR(64) NOT NULL,
    "value" JSONB NOT NULL,
    "instruction" VARCHAR(200),
    "status" "brain_draft_status" NOT NULL DEFAULT 'pending',
    "created_by_type" "actor_type" NOT NULL,
    "created_by_user_id" UUID,
    "job_id" VARCHAR(200),
    "decided_at" TIMESTAMPTZ(3),
    "decided_by_user_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_drafts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_services" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "status" "brain_item_status" NOT NULL DEFAULT 'accepted',
    "source" "brain_source" NOT NULL DEFAULT 'person',
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(1000),
    "price_amount_minor" BIGINT,
    "price_currency" CHAR(3),
    "price_note" VARCHAR(100),
    "updated_by_type" "actor_type" NOT NULL,
    "updated_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_services_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_offers" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "status" "brain_item_status" NOT NULL DEFAULT 'accepted',
    "source" "brain_source" NOT NULL DEFAULT 'person',
    "title" VARCHAR(100) NOT NULL,
    "description" VARCHAR(1000),
    "starts_on" DATE,
    "ends_on" DATE,
    "updated_by_type" "actor_type" NOT NULL,
    "updated_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_offers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_audiences" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "status" "brain_item_status" NOT NULL DEFAULT 'accepted',
    "source" "brain_source" NOT NULL DEFAULT 'person',
    "name" VARCHAR(100) NOT NULL,
    "description" VARCHAR(1000),
    "updated_by_type" "actor_type" NOT NULL,
    "updated_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_audiences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "brain_chunks" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "source_key" VARCHAR(100) NOT NULL,
    "position" INTEGER NOT NULL,
    "content" TEXT NOT NULL,
    "content_hash" CHAR(64) NOT NULL,
    "model" VARCHAR(100) NOT NULL,
    "embedding" extensions.vector(1536) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "brain_chunks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "business_brain_business_id_key" ON "business_brain"("business_id");

-- CreateIndex
CREATE INDEX "brain_drafts_business_id_status_field_key_idx" ON "brain_drafts"("business_id", "status", "field_key");

-- CreateIndex
CREATE INDEX "brain_services_business_id_deleted_at_id_idx" ON "brain_services"("business_id", "deleted_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brain_services_business_id_id_key" ON "brain_services"("business_id", "id");

-- CreateIndex
CREATE INDEX "brain_offers_business_id_deleted_at_id_idx" ON "brain_offers"("business_id", "deleted_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brain_offers_business_id_id_key" ON "brain_offers"("business_id", "id");

-- CreateIndex
CREATE INDEX "brain_audiences_business_id_deleted_at_id_idx" ON "brain_audiences"("business_id", "deleted_at", "id");

-- CreateIndex
CREATE UNIQUE INDEX "brain_audiences_business_id_id_key" ON "brain_audiences"("business_id", "id");

-- CreateIndex
CREATE INDEX "brain_chunks_business_id_source_key_idx" ON "brain_chunks"("business_id", "source_key");

-- AddForeignKey
ALTER TABLE "business_brain" ADD CONSTRAINT "business_brain_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_drafts" ADD CONSTRAINT "brain_drafts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_services" ADD CONSTRAINT "brain_services_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_offers" ADD CONSTRAINT "brain_offers_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_audiences" ADD CONSTRAINT "brain_audiences_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "brain_chunks" ADD CONSTRAINT "brain_chunks_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written below: checks Prisma cannot describe.

-- Money: amount and currency together, never negative (CLAUDE.md rule 16).
ALTER TABLE "brain_services" ADD CONSTRAINT "brain_services_price_check"
  CHECK (("price_amount_minor" IS NULL) = ("price_currency" IS NULL)
     AND ("price_amount_minor" IS NULL OR "price_amount_minor" >= 0));
-- Offer dates in order (both inclusive).
ALTER TABLE "brain_offers" ADD CONSTRAINT "brain_offers_dates_check"
  CHECK ("starts_on" IS NULL OR "ends_on" IS NULL OR "starts_on" <= "ends_on");
-- At most one pending draft per field.
CREATE UNIQUE INDEX "brain_drafts_one_pending_per_field"
  ON "brain_drafts" ("business_id", "field_key") WHERE "status" = 'pending';

-- Vector search: no HNSW index (D17). Prisma 7.10 cannot describe one, so CI's drift check would
-- fail on it. Every search filters by business_id (btree) and orders that business's chunks by
-- cosine distance exactly: correct by construction (no post-filtering) and fast at hundreds of chunks
-- per business. Add HNSW when Prisma supports it or a business has tens of thousands of chunks.
