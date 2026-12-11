-- AlterTable
ALTER TABLE "Venue" ADD COLUMN "salesDisabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "Ticket" ADD COLUMN "checkedInAt" TIMESTAMP(3);
