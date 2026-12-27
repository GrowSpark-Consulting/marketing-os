-- CreateEnum
CREATE TYPE "meta_ad_image_status" AS ENUM ('waiting', 'sending', 'sent', 'refused');

-- CreateTable
CREATE TABLE "meta_ad_images" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "ad_account_external_id" VARCHAR(32) NOT NULL,
    "media_asset_id" UUID NOT NULL,
    "status" "meta_ad_image_status" NOT NULL DEFAULT 'waiting',
    "image_hash" VARCHAR(64),
    "claimed_at" TIMESTAMPTZ(3),
    "sent_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_ad_images_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_images_business_id_id_key" ON "meta_ad_images"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_images_business_id_ad_account_external_id_media_ass_key" ON "meta_ad_images"("business_id", "ad_account_external_id", "media_asset_id");

-- AddForeignKey
ALTER TABLE "meta_ad_images" ADD CONSTRAINT "meta_ad_images_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
