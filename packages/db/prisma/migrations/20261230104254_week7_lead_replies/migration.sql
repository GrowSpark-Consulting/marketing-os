-- CreateEnum
CREATE TYPE "lead_reply_status" AS ENUM ('sending', 'sent', 'skipped', 'failed');

-- CreateTable
CREATE TABLE "lead_replies" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "lead_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "status" "lead_reply_status" NOT NULL,
    "channel" "consent_channel",
    "skipped" JSONB NOT NULL DEFAULT '{}',
    "lead_received_at" TIMESTAMPTZ(3) NOT NULL,
    "first_attempt_at" TIMESTAMPTZ(3),
    "first_attempt_ms" INTEGER,
    "sent_at" TIMESTAMPTZ(3),
    "message_id" VARCHAR(200),
    "last_error" VARCHAR(100),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_replies_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "lead_replies_business_id_contact_id_first_attempt_at_idx" ON "lead_replies"("business_id", "contact_id", "first_attempt_at");

-- CreateIndex
CREATE INDEX "lead_replies_business_id_lead_received_at_idx" ON "lead_replies"("business_id", "lead_received_at");

-- CreateIndex
CREATE UNIQUE INDEX "lead_replies_business_id_lead_id_key" ON "lead_replies"("business_id", "lead_id");

-- AddForeignKey
ALTER TABLE "lead_replies" ADD CONSTRAINT "lead_replies_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "lead_replies" ADD CONSTRAINT "lead_replies_business_id_contact_id_fkey" FOREIGN KEY ("business_id", "contact_id") REFERENCES "contacts"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
