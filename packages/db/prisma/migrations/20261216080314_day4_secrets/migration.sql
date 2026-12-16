-- CreateEnum
CREATE TYPE "secret_kind" AS ENUM ('meta', 'meta_page', 'google', 'linkedin', 'whatsapp');

-- CreateEnum
CREATE TYPE "secret_status" AS ENUM ('active', 'expiring', 'needs_reconnect', 'revoked');

-- CreateTable
CREATE TABLE "secrets" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "kind" "secret_kind" NOT NULL,
    "provider" VARCHAR(32) NOT NULL,
    "external_ref" VARCHAR(255) NOT NULL,
    "ciphertext" BYTEA,
    "iv" BYTEA,
    "auth_tag" BYTEA,
    "wrapped_key" BYTEA,
    "key_version" VARCHAR(16),
    "last_four" VARCHAR(4),
    "status" "secret_status" NOT NULL DEFAULT 'active',
    "expires_at" TIMESTAMPTZ(3),
    "last_checked_at" TIMESTAMPTZ(3),
    "revoked_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "secrets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "secrets_business_id_kind_external_ref_key" ON "secrets"("business_id", "kind", "external_ref");

-- CreateIndex
CREATE UNIQUE INDEX "secrets_business_id_id_key" ON "secrets"("business_id", "id");

-- AddForeignKey
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- Hand-written (D13; Prisma cannot express CHECK constraints, and `migrate diff` ignores them).
-- Key material is complete and exactly sized while a secret is not revoked, and erased once it is
-- (crypto-shredding: a revoked token can never be decrypted again). Every column is tested with
-- IS NOT NULL explicitly, because a CHECK whose result is NULL passes.
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_key_material_check" CHECK (
  (
    "status" <> 'revoked'
    AND "ciphertext" IS NOT NULL
    AND "iv" IS NOT NULL
    AND "auth_tag" IS NOT NULL
    AND "wrapped_key" IS NOT NULL
    AND "key_version" IS NOT NULL
    AND octet_length("ciphertext") > 0
    AND octet_length("iv") = 12
    AND octet_length("auth_tag") = 16
    AND octet_length("wrapped_key") = 60
    AND "revoked_at" IS NULL
  )
  OR (
    "status" = 'revoked'
    AND "ciphertext" IS NULL
    AND "iv" IS NULL
    AND "auth_tag" IS NULL
    AND "wrapped_key" IS NULL
    AND "key_version" IS NULL
    AND "last_four" IS NULL
    AND "revoked_at" IS NOT NULL
  )
);

-- Values the vault writes, checked by the database too.
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_key_version_check" CHECK ("key_version" ~ '^v[1-9][0-9]{0,5}$');
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_provider_check" CHECK ("provider" ~ '^[a-z][a-z0-9_-]{0,31}$');
ALTER TABLE "secrets" ADD CONSTRAINT "secrets_external_ref_check" CHECK (length("external_ref") > 0);
