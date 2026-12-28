-- CreateEnum
CREATE TYPE "forwarder_delivery_status" AS ENUM ('pending', 'done', 'failed');

-- CreateTable
CREATE TABLE "forwarder_pages" (
    "id" UUID NOT NULL,
    "page_id" VARCHAR(32) NOT NULL,
    "spoke" VARCHAR(40) NOT NULL,
    "claimed_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forwarder_pages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forwarder_deliveries" (
    "id" UUID NOT NULL,
    "spoke" VARCHAR(40) NOT NULL,
    "meta_lead_id" VARCHAR(32),
    "meta_page_id" VARCHAR(32),
    "meta_form_id" VARCHAR(32),
    "meta_ad_id" VARCHAR(32),
    "lead_created_time" INTEGER,
    "deletion_id" UUID,
    "status" "forwarder_delivery_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_attempt_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_error" VARCHAR(100),
    "done_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forwarder_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forwarder_nonces" (
    "id" UUID NOT NULL,
    "nonce" VARCHAR(36) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "forwarder_nonces_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "forwarder_pages_page_id_key" ON "forwarder_pages"("page_id");

-- CreateIndex
CREATE INDEX "forwarder_pages_spoke_idx" ON "forwarder_pages"("spoke");

-- CreateIndex
CREATE INDEX "forwarder_deliveries_spoke_status_next_attempt_at_idx" ON "forwarder_deliveries"("spoke", "status", "next_attempt_at");

-- CreateIndex
CREATE INDEX "forwarder_deliveries_status_created_at_idx" ON "forwarder_deliveries"("status", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "forwarder_deliveries_spoke_meta_lead_id_key" ON "forwarder_deliveries"("spoke", "meta_lead_id");

-- CreateIndex
CREATE UNIQUE INDEX "forwarder_deliveries_spoke_deletion_id_key" ON "forwarder_deliveries"("spoke", "deletion_id");

-- CreateIndex
CREATE UNIQUE INDEX "forwarder_nonces_nonce_key" ON "forwarder_nonces"("nonce");

-- CreateIndex
CREATE INDEX "forwarder_nonces_expires_at_idx" ON "forwarder_nonces"("expires_at");

-- AddForeignKey
ALTER TABLE "forwarder_deliveries" ADD CONSTRAINT "forwarder_deliveries_deletion_id_fkey" FOREIGN KEY ("deletion_id") REFERENCES "meta_data_deletions"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
