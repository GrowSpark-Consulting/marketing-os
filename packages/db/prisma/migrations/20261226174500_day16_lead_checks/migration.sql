-- Day 16 (Week 3 plan; D23 "Day 16 results"): CHECK constraints Prisma cannot express.

-- A lead has a contact exactly when it created or matched one.
ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_contact_outcome_check"
  CHECK (("contact_id" IS NULL) = ("contact_outcome" = 'no_contact'));

-- Meta's IDs are digits.
ALTER TABLE "meta_leads" ADD CONSTRAINT "meta_leads_meta_ids_check"
  CHECK ("meta_lead_id" ~ '^[0-9]+$' AND "meta_form_id" ~ '^[0-9]+$' AND "meta_page_id" ~ '^[0-9]+$');

ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_status_check"
  CHECK ("status" IN ('active', 'archived', 'draft', 'deleted', 'unknown'));
ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_json_check"
  CHECK (jsonb_typeof("questions") = 'array'
    AND ("consent" IS NULL OR jsonb_typeof("consent") = 'object'));
ALTER TABLE "lead_forms" ADD CONSTRAINT "lead_forms_leads_count_check" CHECK ("leads_count" >= 0);

-- A failure reason only while the subscription failed.
ALTER TABLE "connected_assets" ADD CONSTRAINT "connected_assets_lead_webhook_failure_check"
  CHECK (("lead_webhook_failure" IS NULL) OR ("lead_webhook_status" = 'failed'));

ALTER TABLE "webhook_events" ADD CONSTRAINT "webhook_events_payload_check"
  CHECK (jsonb_typeof("payload") = 'object');
