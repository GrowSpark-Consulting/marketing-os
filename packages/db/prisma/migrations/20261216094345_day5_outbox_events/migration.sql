-- CreateTable
CREATE TABLE "outbox_events" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "queue" VARCHAR(32) NOT NULL,
    "job_name" VARCHAR(100) NOT NULL,
    "job_id" VARCHAR(200) NOT NULL,
    "payload" JSONB NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_error" VARCHAR(200),
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "outbox_events_business_id_sent_at_created_at_idx" ON "outbox_events"("business_id", "sent_at", "created_at");

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
