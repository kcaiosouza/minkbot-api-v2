-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "PlanType" AS ENUM ('FREE', 'CUSTOM', 'FULL');

-- CreateEnum
CREATE TYPE "PaymentStatus" AS ENUM ('PENDING', 'APPROVED', 'FAILED', 'EXPIRED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "PaymentGateway" AS ENUM ('EFI_PIX', 'MERCADOPAGO', 'STRIPE');

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "password_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "groups" (
    "id" TEXT NOT NULL,
    "group_wid" TEXT NOT NULL,
    "name" TEXT,
    "invite_code" TEXT,
    "claim_code" TEXT,
    "owner_id" TEXT,
    "plan_type" "PlanType" NOT NULL DEFAULT 'FREE',
    "plan_expires_at" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "features" (
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL,
    "is_free_by_default" BOOLEAN NOT NULL DEFAULT false,
    "free_monthly_limit" INTEGER,
    "addon_price" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "features_pkey" PRIMARY KEY ("slug")
);

-- CreateTable
CREATE TABLE "group_features" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "feature_slug" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "custom_monthly_limit" INTEGER,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_features_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "group_usages" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "feature_slug" TEXT NOT NULL,
    "period" TEXT NOT NULL,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "group_usages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payments" (
    "id" TEXT NOT NULL,
    "external_id" TEXT,
    "user_id" TEXT,
    "group_id" TEXT NOT NULL,
    "plan_type" "PlanType" NOT NULL DEFAULT 'FULL',
    "selected_features" JSONB,
    "amount" DOUBLE PRECISION NOT NULL,
    "gateway" "PaymentGateway" NOT NULL DEFAULT 'EFI_PIX',
    "status" "PaymentStatus" NOT NULL DEFAULT 'PENDING',
    "payer_name" TEXT,
    "payer_document" TEXT,
    "pix_copy_paste" TEXT,
    "error_code" TEXT,
    "error_message" TEXT,
    "raw_response" JSONB,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "groups_group_wid_key" ON "groups"("group_wid");

-- CreateIndex
CREATE UNIQUE INDEX "groups_claim_code_key" ON "groups"("claim_code");

-- CreateIndex
CREATE UNIQUE INDEX "group_features_group_id_feature_slug_key" ON "group_features"("group_id", "feature_slug");

-- CreateIndex
CREATE UNIQUE INDEX "group_usages_group_id_feature_slug_period_key" ON "group_usages"("group_id", "feature_slug", "period");

-- CreateIndex
CREATE UNIQUE INDEX "payments_external_id_key" ON "payments"("external_id");

-- AddForeignKey
ALTER TABLE "groups" ADD CONSTRAINT "groups_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_features" ADD CONSTRAINT "group_features_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_features" ADD CONSTRAINT "group_features_feature_slug_fkey" FOREIGN KEY ("feature_slug") REFERENCES "features"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_usages" ADD CONSTRAINT "group_usages_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "group_usages" ADD CONSTRAINT "group_usages_feature_slug_fkey" FOREIGN KEY ("feature_slug") REFERENCES "features"("slug") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

