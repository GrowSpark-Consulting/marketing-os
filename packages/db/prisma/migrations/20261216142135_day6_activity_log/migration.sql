-- CreateEnum
CREATE TYPE "actor_type" AS ENUM ('user', 'ai', 'system');

-- CreateTable
CREATE TABLE "activity_log" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "actor_type" "actor_type" NOT NULL,
    "actor_user_id" UUID,
    "action" VARCHAR(100) NOT NULL,
    "entity_type" VARCHAR(64),
    "entity_id" VARCHAR(200),
    "reason" VARCHAR(1000),
    "request_id" VARCHAR(200) NOT NULL,
    "correlation_id" VARCHAR(128) NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "activity_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "activity_log_business_id_id_idx" ON "activity_log"("business_id", "id");

-- CreateIndex
CREATE INDEX "activity_log_business_id_entity_type_entity_id_idx" ON "activity_log"("business_id", "entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "activity_log_business_id_action_idx" ON "activity_log"("business_id", "action");

-- AddForeignKey
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- Day 6 (CLAUDE.md rule 18): what the application writes, checked by the database too.
-- An AI action always says why; a user action always names the user.
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_ai_reason_check"
  CHECK ("actor_type" <> 'ai' OR ("reason" IS NOT NULL AND length(btrim("reason")) > 0));
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_user_actor_check"
  CHECK ("actor_type" <> 'user' OR "actor_user_id" IS NOT NULL);
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_action_check"
  CHECK ("action" ~ '^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$');
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_entity_check"
  CHECK (("entity_type" IS NULL) = ("entity_id" IS NULL));
ALTER TABLE "activity_log" ADD CONSTRAINT "activity_log_metadata_check"
  CHECK (jsonb_typeof("metadata") = 'object');

-- Append-only: no UPDATE, DELETE or TRUNCATE, whoever runs it (the application role, a raw SQL
-- statement, a cascade). The hard-delete job (D11 item 4) will need its own, deliberate path.
CREATE FUNCTION "activity_log_append_only"() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'activity_log is append-only: % is not allowed', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$;

CREATE TRIGGER "activity_log_no_update_delete"
  BEFORE UPDATE OR DELETE ON "activity_log"
  FOR EACH ROW EXECUTE FUNCTION "activity_log_append_only"();

CREATE TRIGGER "activity_log_no_truncate"
  BEFORE TRUNCATE ON "activity_log"
  FOR EACH STATEMENT EXECUTE FUNCTION "activity_log_append_only"();
