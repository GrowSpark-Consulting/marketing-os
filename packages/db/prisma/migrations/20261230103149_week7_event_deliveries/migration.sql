-- CreateEnum
CREATE TYPE "event_delivery_status" AS ENUM ('pending', 'processing', 'done', 'parked', 'dead');

-- CreateTable
CREATE TABLE "event_deliveries" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "event_id" UUID NOT NULL,
    "event_type" VARCHAR(100) NOT NULL,
    "event_version" INTEGER NOT NULL,
    "consumer" VARCHAR(64) NOT NULL,
    "event" JSONB NOT NULL,
    "status" "event_delivery_status" NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "retries" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(100),
    "next_attempt_at" TIMESTAMPTZ(3),
    "processed_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "event_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "event_deliveries_business_id_status_updated_at_idx" ON "event_deliveries"("business_id", "status", "updated_at");

-- CreateIndex
CREATE INDEX "event_deliveries_business_id_event_type_created_at_idx" ON "event_deliveries"("business_id", "event_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "event_deliveries_business_id_consumer_event_id_key" ON "event_deliveries"("business_id", "consumer", "event_id");

-- AddForeignKey
ALTER TABLE "event_deliveries" ADD CONSTRAINT "event_deliveries_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
