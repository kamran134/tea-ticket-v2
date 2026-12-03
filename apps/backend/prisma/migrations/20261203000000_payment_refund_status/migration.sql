-- AlterEnum
ALTER TYPE "ConfirmationSource" ADD VALUE 'FREE';

-- CreateEnum
CREATE TYPE "PaymentRefundStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- AlterTable: refunds recorded before this migration were written only after the
-- bank approved them, so the SUCCEEDED default is correct for existing rows.
ALTER TABLE "PaymentRefund"
  ADD COLUMN "status" "PaymentRefundStatus" NOT NULL DEFAULT 'SUCCEEDED',
  ADD COLUMN "failureReason" TEXT,
  ADD COLUMN "resolvedAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "PaymentRefund_status_idx" ON "PaymentRefund"("status");
