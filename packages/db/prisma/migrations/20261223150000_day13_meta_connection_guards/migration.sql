-- DropIndex
DROP INDEX "meta_connect_states_state_hash_key";

-- AlterTable
ALTER TABLE "meta_connect_states" ADD COLUMN     "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable
ALTER TABLE "meta_data_deletions" DROP COLUMN "received_at",
ADD COLUMN     "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateIndex
CREATE UNIQUE INDEX "meta_connect_states_business_id_state_hash_key" ON "meta_connect_states"("business_id", "state_hash");

