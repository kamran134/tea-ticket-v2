-- Existing hidden events may have been published previously.
ALTER TABLE "Venue" ADD COLUMN "draft" BOOLEAN NOT NULL DEFAULT false;
