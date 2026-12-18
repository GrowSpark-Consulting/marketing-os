-- CreateEnum
CREATE TYPE "media_kind" AS ENUM ('image', 'video');

-- CreateEnum
CREATE TYPE "media_status" AS ENUM ('uploading', 'processing', 'ready', 'failed');

-- CreateTable
CREATE TABLE "media_folders" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "name_key" VARCHAR(60) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_folders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_assets" (
    "business_id" UUID NOT NULL,
    "id" UUID NOT NULL,
    "folder_id" UUID,
    "kind" "media_kind" NOT NULL,
    "status" "media_status" NOT NULL DEFAULT 'uploading',
    "file_name" VARCHAR(255) NOT NULL,
    "content_type" VARCHAR(100) NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "storage_key" VARCHAR(500) NOT NULL,
    "thumbnail_key" VARCHAR(500),
    "width" INTEGER,
    "height" INTEGER,
    "duration_ms" INTEGER,
    "alt_text" VARCHAR(300) NOT NULL DEFAULT '',
    "tags" VARCHAR(40)[] DEFAULT ARRAY[]::VARCHAR(40)[],
    "failure_reason" VARCHAR(300),
    "created_by_user_id" UUID,
    "deleted_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "media_folders_business_id_created_at_idx" ON "media_folders"("business_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "media_folders_business_id_id_key" ON "media_folders"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "media_folders_business_id_name_key_key" ON "media_folders"("business_id", "name_key");

-- CreateIndex
CREATE INDEX "media_assets_business_id_deleted_at_created_at_id_idx" ON "media_assets"("business_id", "deleted_at", "created_at" DESC, "id" DESC);

-- CreateIndex
CREATE INDEX "media_assets_business_id_folder_id_idx" ON "media_assets"("business_id", "folder_id");

-- CreateIndex
CREATE INDEX "media_assets_business_id_kind_idx" ON "media_assets"("business_id", "kind");

-- CreateIndex
CREATE UNIQUE INDEX "media_assets_business_id_id_key" ON "media_assets"("business_id", "id");

-- AddForeignKey
ALTER TABLE "media_folders" ADD CONSTRAINT "media_folders_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE CASCADE ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "media_assets" ADD CONSTRAINT "media_assets_business_id_folder_id_fkey" FOREIGN KEY ("business_id", "folder_id") REFERENCES "media_folders"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;
