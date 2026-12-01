-- Buyer contacts are no longer collected. Existing values stay.
ALTER TABLE "PaymentRequest" ALTER COLUMN "name" DROP NOT NULL,
ALTER COLUMN "phone" DROP NOT NULL;
