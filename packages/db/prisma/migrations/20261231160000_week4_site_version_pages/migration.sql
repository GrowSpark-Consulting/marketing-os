-- AlterTable
ALTER TABLE "site_versions" ADD COLUMN     "pages" JSONB NOT NULL DEFAULT '[]';
