-- CreateEnum
CREATE TYPE "approval_status" AS ENUM ('pending', 'approved', 'rejected', 'expired', 'cancelled');

-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN     "run_at" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "approvals" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "action_type" VARCHAR(100) NOT NULL,
    "status" "approval_status" NOT NULL DEFAULT 'pending',
    "title" VARCHAR(200) NOT NULL,
    "summary" VARCHAR(1000) NOT NULL,
    "details" JSONB NOT NULL DEFAULT '[]',
    "payload" JSONB NOT NULL,
    "requested_by_type" "actor_type" NOT NULL,
    "requested_by_user_id" UUID,
    "reason" VARCHAR(1000),
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "decided_by_user_id" UUID,
    "decided_at" TIMESTAMPTZ(3),
    "decision_note" VARCHAR(1000),
    "job_id" VARCHAR(200),
    "correlation_id" VARCHAR(128) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approvals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "type" VARCHAR(64) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "body" VARCHAR(1000) NOT NULL,
    "link" VARCHAR(500),
    "entity_type" VARCHAR(64),
    "entity_id" VARCHAR(200),
    "dedupe_key" VARCHAR(200),
    "read_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "key" VARCHAR(200) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "response_status" INTEGER,
    "response_body" JSONB,
    "locked_until" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_idempotency_keys" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "key" VARCHAR(200) NOT NULL,
    "fingerprint" CHAR(64) NOT NULL,
    "response_status" INTEGER,
    "response_body" JSONB,
    "locked_until" TIMESTAMPTZ(3) NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_idempotency_keys_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approvals_business_id_status_id_idx" ON "approvals"("business_id", "status", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approvals_business_id_id_key" ON "approvals"("business_id", "id");

-- CreateIndex
CREATE INDEX "notifications_business_id_membership_id_id_idx" ON "notifications"("business_id", "membership_id", "id");

-- CreateIndex
CREATE INDEX "notifications_business_id_membership_id_read_at_idx" ON "notifications"("business_id", "membership_id", "read_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_business_id_membership_id_dedupe_key_key" ON "notifications"("business_id", "membership_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "idempotency_keys_business_id_expires_at_idx" ON "idempotency_keys"("business_id", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "idempotency_keys_business_id_user_id_key_key" ON "idempotency_keys"("business_id", "user_id", "key");

-- CreateIndex
CREATE INDEX "user_idempotency_keys_expires_at_idx" ON "user_idempotency_keys"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_idempotency_keys_user_id_key_key" ON "user_idempotency_keys"("user_id", "key");

-- AddForeignKey
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_business_id_membership_id_fkey" FOREIGN KEY ("business_id", "membership_id") REFERENCES "memberships"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "user_idempotency_keys" ADD CONSTRAINT "user_idempotency_keys_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written checks (day 6). Prisma cannot express CHECK constraints.

-- An AI request always carries its reason (CLAUDE.md rule 18); a user request names its user.
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_ai_reason_check"
  CHECK ("requested_by_type" <> 'ai' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0));
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_user_requester_check"
  CHECK ("requested_by_type" <> 'user' OR "requested_by_user_id" IS NOT NULL);
-- Approved or rejected means a person decided, at a time. Pending means nobody did.
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_decision_check"
  CHECK (
    ("status" IN ('approved', 'rejected') AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    OR ("status" = 'pending' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL AND "job_id" IS NULL)
    OR ("status" IN ('expired', 'cancelled') AND "decided_at" IS NOT NULL)
  );
-- A rejection always says why.
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_reject_note_check"
  CHECK ("status" <> 'rejected' OR ("decision_note" IS NOT NULL AND length(btrim("decision_note")) > 0));
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_payload_object_check"
  CHECK (jsonb_typeof("payload") = 'object');
ALTER TABLE "approvals" ADD CONSTRAINT "approvals_details_array_check"
  CHECK (jsonb_typeof("details") = 'array');

-- A notification links only into the app: a path, never an external URL.
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_link_check"
  CHECK ("link" IS NULL OR ("link" LIKE '/%' AND "link" NOT LIKE '//%'));
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_entity_check"
  CHECK (("entity_type" IS NULL) = ("entity_id" IS NULL));

ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_response_check"
  CHECK (("response_status" IS NULL) = ("response_body" IS NULL));
ALTER TABLE "user_idempotency_keys" ADD CONSTRAINT "user_idempotency_keys_response_check"
  CHECK (("response_status" IS NULL) = ("response_body" IS NULL));
