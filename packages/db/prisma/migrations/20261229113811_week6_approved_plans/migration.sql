-- CreateEnum
CREATE TYPE "approved_plan_kind" AS ENUM ('social_content', 'blog_topics');

-- CreateTable
CREATE TABLE "approved_plans" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "kind" "approved_plan_kind" NOT NULL,
    "plan_id" UUID NOT NULL,
    "version" INTEGER NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "max_items" INTEGER NOT NULL,
    "approval_id" UUID,
    "approved_by_user_id" UUID NOT NULL,
    "superseded_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approved_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approved_plan_items" (
    "id" UUID NOT NULL,
    "business_id" UUID NOT NULL,
    "approved_plan_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approved_plan_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "approved_plans_business_id_kind_plan_id_idx" ON "approved_plans"("business_id", "kind", "plan_id");

-- CreateIndex
CREATE INDEX "approved_plans_business_id_approval_id_idx" ON "approved_plans"("business_id", "approval_id");

-- CreateIndex
CREATE UNIQUE INDEX "approved_plans_business_id_id_key" ON "approved_plans"("business_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "approved_plan_items_business_id_approved_plan_id_item_id_key" ON "approved_plan_items"("business_id", "approved_plan_id", "item_id");

-- AddForeignKey
ALTER TABLE "approved_plans" ADD CONSTRAINT "approved_plans_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approved_plans" ADD CONSTRAINT "approved_plans_business_id_approval_id_fkey" FOREIGN KEY ("business_id", "approval_id") REFERENCES "approvals"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approved_plan_items" ADD CONSTRAINT "approved_plan_items_business_id_fkey" FOREIGN KEY ("business_id") REFERENCES "businesses"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "approved_plan_items" ADD CONSTRAINT "approved_plan_items_business_id_approved_plan_id_fkey" FOREIGN KEY ("business_id", "approved_plan_id") REFERENCES "approved_plans"("business_id", "id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- One approval in force per plan.
CREATE UNIQUE INDEX "approved_plans_one_in_force" ON "approved_plans"("business_id", "kind", "plan_id") WHERE "superseded_at" IS NULL;
ALTER TABLE "approved_plans" ADD CONSTRAINT "approved_plans_limits_check"
  CHECK ("version" > 0 AND "max_items" > 0 AND "starts_on" <= "ends_on");

-- One post on its own: also one that its approved plan does not cover (D40).
UPDATE "action_policies" SET "label" = 'Change a published post, or publish one outside the approved plan'
  WHERE "action_type" = 'social.post.publish_live_change';
