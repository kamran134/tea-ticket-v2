-- AlterTable
ALTER TABLE "Venue" ADD COLUMN     "admissionZoneId" TEXT,
ADD COLUMN     "generalAdmission" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "Venue_admissionZoneId_key" ON "Venue"("admissionZoneId");

-- AddForeignKey
ALTER TABLE "Venue" ADD CONSTRAINT "Venue_admissionZoneId_fkey" FOREIGN KEY ("admissionZoneId") REFERENCES "Zone"("id") ON DELETE SET NULL ON UPDATE CASCADE;
