-- CreateEnum
CREATE TYPE "MetaConversionStatus" AS ENUM ('WAITING', 'PENDING', 'PROCESSING', 'SENT', 'FAILED');

-- CreateTable
CREATE TABLE "MetaConversion" (
    "id" TEXT NOT NULL,
    "paymentId" TEXT NOT NULL,
    "status" "MetaConversionStatus" NOT NULL DEFAULT 'WAITING',
    "fbp" TEXT,
    "fbc" TEXT,
    "clientIp" TEXT,
    "clientUserAgent" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MetaConversion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "MetaConversion_paymentId_key" ON "MetaConversion"("paymentId");

-- CreateIndex
CREATE INDEX "MetaConversion_status_nextAttemptAt_idx" ON "MetaConversion"("status", "nextAttemptAt");

-- AddForeignKey
ALTER TABLE "MetaConversion" ADD CONSTRAINT "MetaConversion_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "Payment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
