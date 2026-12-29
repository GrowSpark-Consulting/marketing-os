-- Day 33 (D36): deleting a whole business.

-- AlterTable
ALTER TABLE "businesses" ADD COLUMN     "deletion_due_at" TIMESTAMPTZ(3),
ADD COLUMN     "deletion_requested_at" TIMESTAMPTZ(3),
ADD COLUMN     "deletion_requested_by_user_id" UUID,
ADD COLUMN     "deletion_stopped_at" TIMESTAMPTZ(3),
ADD COLUMN     "erase_started_at" TIMESTAMPTZ(3);

-- Requested and due go together, and nothing is stopped or erased without them.
ALTER TABLE "businesses" ADD CONSTRAINT "businesses_deletion_check" CHECK (
  ("deletion_requested_at" IS NULL) = ("deletion_due_at" IS NULL)
  AND ("deletion_requested_at" IS NOT NULL OR (
    "deletion_requested_by_user_id" IS NULL
    AND "deletion_stopped_at" IS NULL
    AND "erase_started_at" IS NULL
  ))
);

-- CreateTable
CREATE TABLE "business_deletions" (
    "id" UUID NOT NULL,
    "deleted_business_id" UUID NOT NULL,
    "requested_by_user_id" UUID,
    "requested_at" TIMESTAMPTZ(3) NOT NULL,
    "deleted_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_deletions_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "business_deletions_deleted_business_id_key" ON "business_deletions"("deleted_business_id");

-- CreateIndex
CREATE INDEX "contacts_business_id_customer_first_touch_id_idx" ON "contacts"("business_id", "customer_first_touch_id");

-- CreateIndex
CREATE INDEX "contacts_business_id_customer_last_touch_id_idx" ON "contacts"("business_id", "customer_last_touch_id");

-- The activity log stays append-only (rule 18). The one exception: the entries of a business whose data is being
-- erased may be deleted, never changed. `erase_started_at` is set only by the deletion job, after the grace period.
CREATE OR REPLACE FUNCTION "activity_log_append_only"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' AND EXISTS (
    SELECT 1 FROM "public"."businesses"
     WHERE "id" = OLD."business_id" AND "erase_started_at" IS NOT NULL
  ) THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'activity_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

-- How long an Owner can still change their mind (days, 1 to 90).
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2c100-3300-7d33-9a00-5c0b2e1d4a33', 'business.deletion_grace_days', '7')
ON CONFLICT ("key") DO NOTHING;
