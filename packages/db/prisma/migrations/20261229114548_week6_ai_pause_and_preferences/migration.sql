-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "membership_id" UUID NOT NULL,
    "alert" VARCHAR(64) NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_business_id_membership_id_alert_key" ON "notification_preferences"("business_id", "membership_id", "alert");

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_business_id_membership_id_fkey" FOREIGN KEY ("business_id", "membership_id") REFERENCES "memberships"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- What goes on while an Owner has paused the AI of their business (D41): AI tasks and gateway actions, with a name for people.
INSERT INTO "platform_settings" ("id", "key", "value") VALUES
  ('01a2c300-3900-7d41-9a00-5c0b2e1d4a41', 'ai.owner_pause_keeps_running',
   '[{"label": "Instant replies to new leads, with an approved template", "tasks": ["leads.instant_reply"], "actions": ["lead.instant_reply"]}, {"label": "Automations that are already on", "tasks": [], "actions": ["automation.run"]}]')
ON CONFLICT ("key") DO NOTHING;
