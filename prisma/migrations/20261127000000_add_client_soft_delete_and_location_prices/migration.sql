-- AlterTable
ALTER TABLE "clients" ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "locations" ADD COLUMN IF NOT EXISTS "default_group_price" DOUBLE PRECISION;
ALTER TABLE "locations" ADD COLUMN IF NOT EXISTS "default_individual_price" DOUBLE PRECISION;
