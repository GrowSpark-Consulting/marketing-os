-- CreateEnum
CREATE TYPE "connection_status" AS ENUM ('active', 'expiring', 'needs_reconnect', 'disconnected');

-- CreateEnum
CREATE TYPE "connection_reconnect_reason" AS ENUM ('missing_permissions', 'token_expired', 'token_invalid', 'access_removed');

-- CreateEnum
CREATE TYPE "connected_asset_kind" AS ENUM ('ad_account', 'page', 'instagram_account', 'pixel');

-- CreateEnum
CREATE TYPE "meta_data_deletion_kind" AS ENUM ('deauthorize', 'data_deletion');

-- CreateEnum
CREATE TYPE "meta_data_deletion_status" AS ENUM ('received', 'in_progress', 'completed');

-- AlterTable
ALTER TABLE "scheduled_tasks" ADD COLUMN     "hidden" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "connected_accounts" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "status" "connection_status" NOT NULL,
    "reconnect_reason" "connection_reconnect_reason",
    "missing_permissions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "external_user_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "portfolio_external_id" VARCHAR(32),
    "portfolio_name" VARCHAR(255),
    "secret_id" UUID,
    "connected_by_user_id" UUID,
    "connected_at" TIMESTAMPTZ(3),
    "access_expires_at" TIMESTAMPTZ(3),
    "last_checked_at" TIMESTAMPTZ(3),
    "disconnected_at" TIMESTAMPTZ(3),
    "disconnected_by_type" "actor_type",
    "disconnected_by_user_id" UUID,
    "assets_synced_at" TIMESTAMPTZ(3),
    "sync_job_id" VARCHAR(200),
    "default_ad_account_id" UUID,
    "default_page_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connected_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "connected_assets" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "connected_account_id" UUID NOT NULL,
    "kind" "connected_asset_kind" NOT NULL,
    "external_id" VARCHAR(32) NOT NULL,
    "name" VARCHAR(255) NOT NULL,
    "selected" BOOLEAN NOT NULL DEFAULT false,
    "problems" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "currency" CHAR(3),
    "spend_cap_minor" BIGINT,
    "amount_spent_minor" BIGINT,
    "details" JSONB NOT NULL DEFAULT '{}',
    "checked_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "connected_assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_connect_states" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "state_hash" CHAR(64) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "used_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_connect_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "meta_data_deletions" (
    "id" UUID NOT NULL,
    "kind" "meta_data_deletion_kind" NOT NULL,
    "confirmation_code" VARCHAR(22) NOT NULL,
    "request_hash" CHAR(64) NOT NULL,
    "external_user_hash" CHAR(64) NOT NULL,
    "status" "meta_data_deletion_status" NOT NULL DEFAULT 'received',
    "pending_businesses" INTEGER NOT NULL DEFAULT 0,
    "received_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(3),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_data_deletions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "connected_accounts_business_id_status_idx" ON "connected_accounts"("business_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "connected_accounts_business_id_provider_key" ON "connected_accounts"("business_id", "provider");

-- CreateIndex
CREATE UNIQUE INDEX "connected_accounts_business_id_id_key" ON "connected_accounts"("business_id", "id");

-- CreateIndex
CREATE INDEX "connected_assets_business_id_connected_account_id_kind_idx" ON "connected_assets"("business_id", "connected_account_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "connected_assets_business_id_kind_external_id_key" ON "connected_assets"("business_id", "kind", "external_id");

-- CreateIndex
CREATE UNIQUE INDEX "connected_assets_business_id_id_key" ON "connected_assets"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_connect_states_state_hash_key" ON "meta_connect_states"("state_hash");

-- CreateIndex
CREATE INDEX "meta_connect_states_business_id_used_at_idx" ON "meta_connect_states"("business_id", "used_at");

-- CreateIndex
CREATE UNIQUE INDEX "meta_data_deletions_confirmation_code_key" ON "meta_data_deletions"("confirmation_code");

-- CreateIndex
CREATE UNIQUE INDEX "meta_data_deletions_request_hash_key" ON "meta_data_deletions"("request_hash");

-- AddForeignKey
ALTER TABLE "connected_accounts" ADD CONSTRAINT "connected_accounts_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "connected_accounts" ADD CONSTRAINT "connected_accounts_business_id_secret_id_fkey" FOREIGN KEY ("business_id", "secret_id") REFERENCES "secrets"("business_id", "id") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "connected_accounts" ADD CONSTRAINT "connected_accounts_business_id_default_ad_account_id_fkey" FOREIGN KEY ("business_id", "default_ad_account_id") REFERENCES "connected_assets"("business_id", "id") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "connected_accounts" ADD CONSTRAINT "connected_accounts_business_id_default_page_id_fkey" FOREIGN KEY ("business_id", "default_page_id") REFERENCES "connected_assets"("business_id", "id") ON DELETE NO ACTION ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "connected_assets" ADD CONSTRAINT "connected_assets_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "connected_assets" ADD CONSTRAINT "connected_assets_business_id_connected_account_id_fkey" FOREIGN KEY ("business_id", "connected_account_id") REFERENCES "connected_accounts"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "meta_connect_states" ADD CONSTRAINT "meta_connect_states_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
