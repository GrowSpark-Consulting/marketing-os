-- CreateTable
CREATE TABLE "business_metrics_daily" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "module" VARCHAR(20) NOT NULL,
    "metric" VARCHAR(60) NOT NULL,
    "source" "touch_source",
    "campaign_id" UUID,
    "currency" CHAR(3),
    "series" VARCHAR(160) NOT NULL,
    "value" BIGINT NOT NULL,
    "as_of" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "business_metrics_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metrics_refresh_marks" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "date" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "metrics_refresh_marks_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "business_metrics_daily_business_id_campaign_id_idx" ON "business_metrics_daily"("business_id", "campaign_id");

-- CreateIndex
CREATE UNIQUE INDEX "business_metrics_daily_business_id_date_module_series_key" ON "business_metrics_daily"("business_id", "date", "module", "series");

-- CreateIndex
CREATE INDEX "metrics_refresh_marks_business_id_idx" ON "metrics_refresh_marks"("business_id");

-- CreateIndex
CREATE INDEX "contact_events_business_id_type_occurred_at_idx" ON "contact_events"("business_id", "type", "occurred_at");

-- CreateIndex
CREATE INDEX "contact_touches_business_id_occurred_at_idx" ON "contact_touches"("business_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "business_metrics_daily" ADD CONSTRAINT "business_metrics_daily_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "business_metrics_daily" ADD CONSTRAINT "business_metrics_daily_business_id_campaign_id_fkey" FOREIGN KEY ("business_id", "campaign_id") REFERENCES "campaigns"("business_id", "id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "metrics_refresh_marks" ADD CONSTRAINT "metrics_refresh_marks_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- ---- What the daily numbers are worked out from (D45) ----------------------------------------------------------

-- Our IDs are UUID v7 (rule 5) also when the database makes them.
CREATE FUNCTION "uuid_v7"() RETURNS uuid LANGUAGE sql VOLATILE AS $$
  SELECT encode(
    set_bit(set_bit(
      overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3)
        FROM 1 FOR 6),
      52, 1), 53, 1),
    'hex')::uuid
$$;

-- A day of the rollup that is out of date, noted by the change itself, whoever writes it. One row per change, never "only when
-- there is none yet": the refresh deletes marks while others commit, and a mark that was not written would be lost.
CREATE FUNCTION "metrics_mark"("business" uuid, "at" timestamptz) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "metrics_refresh_marks" ("id", "business_id", "date")
  SELECT "uuid_v7"(),
    b."id", ("at" AT TIME ZONE b."timezone")::date
  FROM "businesses" b WHERE b."id" = "business";
$$;

CREATE FUNCTION "contact_touches_metrics"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "metrics_mark"(NEW."business_id", NEW."occurred_at");
  RETURN NULL;
END $$;
-- An import is never a lead (D24).
CREATE TRIGGER "contact_touches_metrics" AFTER INSERT ON "contact_touches"
  FOR EACH ROW WHEN (NEW."source" <> 'import') EXECUTE FUNCTION "contact_touches_metrics"();

CREATE FUNCTION "contact_events_metrics"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "metrics_mark"(NEW."business_id", NEW."occurred_at");
  RETURN NULL;
END $$;
CREATE TRIGGER "contact_events_metrics" AFTER INSERT ON "contact_events"
  FOR EACH ROW WHEN (NEW."type" = 'lead_status.changed') EXECUTE FUNCTION "contact_events_metrics"();

CREATE FUNCTION "contacts_metrics"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD."customer_since" IS NOT NULL THEN
    PERFORM "metrics_mark"(OLD."business_id", OLD."customer_since");
  END IF;
  IF NEW."customer_since" IS NOT NULL THEN
    PERFORM "metrics_mark"(NEW."business_id", NEW."customer_since");
  END IF;
  -- Deleted, restored, or to be erased: everything the contact counted for changes.
  IF TG_OP = 'UPDATE' AND (OLD."deleted_at" IS NULL AND OLD."erase_requested_at" IS NULL)
      IS DISTINCT FROM (NEW."deleted_at" IS NULL AND NEW."erase_requested_at" IS NULL) THEN
    PERFORM "metrics_mark"(t."business_id", t."occurred_at") FROM "contact_touches" t
      WHERE t."business_id" = NEW."business_id" AND t."contact_id" = NEW."id" AND t."source" <> 'import';
    PERFORM "metrics_mark"(e."business_id", e."occurred_at") FROM "contact_events" e
      WHERE e."business_id" = NEW."business_id" AND e."contact_id" = NEW."id" AND e."type" = 'lead_status.changed';
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER "contacts_metrics_insert" AFTER INSERT ON "contacts"
  FOR EACH ROW WHEN (NEW."customer_since" IS NOT NULL) EXECUTE FUNCTION "contacts_metrics"();
CREATE TRIGGER "contacts_metrics_update"
  AFTER UPDATE OF "lead_status", "customer_since", "customer_value_minor", "customer_value_currency",
    "customer_first_touch_id", "customer_last_touch_id", "deleted_at", "erase_requested_at" ON "contacts"
  FOR EACH ROW WHEN (
    (OLD."lead_status", OLD."customer_since", OLD."customer_value_minor", OLD."customer_value_currency",
      OLD."customer_first_touch_id", OLD."customer_last_touch_id", OLD."deleted_at", OLD."erase_requested_at")
    IS DISTINCT FROM
    (NEW."lead_status", NEW."customer_since", NEW."customer_value_minor", NEW."customer_value_currency",
      NEW."customer_first_touch_id", NEW."customer_last_touch_id", NEW."deleted_at", NEW."erase_requested_at")
  ) EXECUTE FUNCTION "contacts_metrics"();

-- Every day begins at another moment: a mark without a day is "all of them".
CREATE FUNCTION "businesses_metrics"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM "metrics_mark"(NEW."id", NULL);
  RETURN NULL;
END $$;
CREATE TRIGGER "businesses_metrics" AFTER UPDATE OF "timezone" ON "businesses"
  FOR EACH ROW WHEN (OLD."timezone" IS DISTINCT FROM NEW."timezone") EXECUTE FUNCTION "businesses_metrics"();

-- The history of every business that is there already is worked out the first time its dashboard is opened.
SELECT "metrics_mark"("id", NULL) FROM "businesses";
