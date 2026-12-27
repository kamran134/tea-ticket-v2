CREATE TABLE "PaymentDiagnostic" (
  "id" TEXT PRIMARY KEY,
  "checkoutId" TEXT, "detail" TEXT, "paymentId" TEXT REFERENCES "Payment"("id") ON DELETE CASCADE,
  "event" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "PaymentDiagnostic_createdAt_idx" ON "PaymentDiagnostic"("createdAt");
CREATE INDEX "PaymentDiagnostic_paymentId_idx" ON "PaymentDiagnostic"("paymentId");

-- Capture transitions even for bulk expiration and late bank confirmations.
CREATE FUNCTION log_payment_status() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "PaymentDiagnostic" ("id", "paymentId", "event", "detail", "createdAt")
  VALUES (gen_random_uuid()::text, NEW.id, 'Изменён статус платежа',
    concat_ws(' · ', OLD.status::text || ' → ' || NEW.status::text, NEW."failureCode"), clock_timestamp() AT TIME ZONE 'UTC');
  RETURN NEW;
END;
$$;
CREATE TRIGGER payment_status_changed AFTER UPDATE OF status ON "Payment"
  FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION log_payment_status();
