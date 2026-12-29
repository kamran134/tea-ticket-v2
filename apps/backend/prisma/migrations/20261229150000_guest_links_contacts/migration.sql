ALTER TABLE "Venue" ADD COLUMN "cancelled" BOOLEAN NOT NULL DEFAULT false, ADD COLUMN "contacts" JSONB;
ALTER TABLE "Ticket" ADD COLUMN "buyerName" TEXT;
CREATE TABLE "ContactTemplate" (
  "id" TEXT PRIMARY KEY, "ownerId" TEXT NOT NULL, "name" TEXT NOT NULL, "content" JSONB NOT NULL
);
CREATE INDEX "ContactTemplate_ownerId_idx" ON "ContactTemplate"("ownerId");
CREATE TABLE "GuestLink" (
  "id" TEXT PRIMARY KEY, "venueId" TEXT NOT NULL REFERENCES "Venue"("id") ON UPDATE CASCADE,
  "tokenHash" TEXT NOT NULL UNIQUE, "label" TEXT NOT NULL, "format" TEXT NOT NULL,
  "bookings" BOOLEAN NOT NULL, "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3), "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "GuestLink_venueId_idx" ON "GuestLink"("venueId");
UPDATE "AdminRole" SET permissions = array_replace(array_remove(permissions, 'tickets.delete'), 'events.delete', 'events.deletetemplates');
UPDATE "AdminRole" SET permissions = array_append(permissions, 'tickets.export') WHERE slug = 'admin' AND "isSystem" AND NOT ('tickets.export' = ANY(permissions));
UPDATE "CheckinPass" p SET "expiresAt" = LEAST(p."expiresAt", v.date + interval '2 hours')
FROM "Venue" v WHERE p."venueId" = v.id AND v.date IS NOT NULL;
