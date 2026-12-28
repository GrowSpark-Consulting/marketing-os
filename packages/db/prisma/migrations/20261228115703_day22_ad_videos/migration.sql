-- CreateEnum
CREATE TYPE "meta_ad_video_status" AS ENUM ('waiting', 'uploading', 'processing', 'ready', 'failed');

-- AlterTable
ALTER TABLE "ad_creatives" ADD COLUMN     "format" VARCHAR(20);

-- CreateTable
CREATE TABLE "meta_ad_videos" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "ad_account_external_id" VARCHAR(32) NOT NULL,
    "media_asset_id" UUID NOT NULL,
    "status" "meta_ad_video_status" NOT NULL DEFAULT 'waiting',
    "meta_video_id" VARCHAR(32),
    "upload_url" VARCHAR(2000),
    "failure_reason" VARCHAR(500),
    "duration_ms" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "thumbnail_hashes" JSONB NOT NULL DEFAULT '{}',
    "claimed_by" VARCHAR(100),
    "claimed_at" TIMESTAMPTZ(3),
    "troubles" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "uploaded_at" TIMESTAMPTZ(3),
    "ready_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "meta_ad_videos_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_videos_business_id_id_key" ON "meta_ad_videos"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "meta_ad_videos_business_id_ad_account_external_id_media_ass_key" ON "meta_ad_videos"("business_id", "ad_account_external_id", "media_asset_id");

-- AddForeignKey
ALTER TABLE "meta_ad_videos" ADD CONSTRAINT "meta_ad_videos_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;
