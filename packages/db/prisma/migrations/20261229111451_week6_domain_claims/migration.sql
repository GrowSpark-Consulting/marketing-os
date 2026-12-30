-- CreateEnum
CREATE TYPE "domain_claim_status" AS ENUM ('claimed', 'live', 'released');

-- CreateTable
CREATE TABLE "domain_claims" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "domain" VARCHAR(253) NOT NULL,
    "site_id" UUID,
    "status" "domain_claim_status" NOT NULL DEFAULT 'claimed',
    "claimed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "live_at" TIMESTAMPTZ(3),
    "released_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "domain_claims_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "domain_claims_business_id_domain_idx" ON "domain_claims"("business_id", "domain");

-- AddForeignKey
ALTER TABLE "domain_claims" ADD CONSTRAINT "domain_claims_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- One holder per web address across all businesses (D38). Not in the Prisma schema: it cannot say "where".
CREATE UNIQUE INDEX "domain_claims_one_holder_per_domain"
  ON "domain_claims" ("domain") WHERE "status" <> 'released';

-- Stored in one form only, or the same address could have two holders; live and released say since when.
ALTER TABLE "domain_claims" ADD CONSTRAINT "domain_claims_check" CHECK (
  "domain" ~ '^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$' AND "domain" LIKE '%.%'
  AND ("status" <> 'live' OR "live_at" IS NOT NULL)
  AND ("status" = 'released') = ("released_at" IS NOT NULL)
);
