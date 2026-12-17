import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { AppError, ErrorCodes } from '../errors';
import {
  ACTIVE_TICKET_STATUSES,
  loadZonesWithAvailability,
  type ZoneWithAvailability,
} from './zone-availability';

/**
 * General admission: an event sold without a seat map. The buyer only picks how many
 * tickets; they come from one GENERAL zone that the event form prices and sizes
 * (Venue.admissionZoneId). Every other path keeps working on zones, so booking, payment,
 * promo codes, stats and check-in need no special case.
 */

/** Zone name printed on tickets, PDFs and in the admin list. */
export const ADMISSION_ZONE_NAME = 'Входной билет';

export const admissionInputSchema = z.object({
  price: z.number().positive().max(100_000),
  capacity: z.number().int().positive().max(100_000),
});
export type AdmissionInput = z.infer<typeof admissionInputSchema>;

type VenueMode = { generalAdmission: boolean; admissionZoneId: string | null };

/**
 * Zones a venue sells in its current mode: only the admission zone while general
 * admission is on, every other zone while it is off.
 */
export function sellableZoneWhere(venue: VenueMode): Prisma.ZoneWhereInput {
  if (venue.generalAdmission) return { id: venue.admissionZoneId ?? '' };
  return venue.admissionZoneId ? { id: { not: venue.admissionZoneId } } : {};
}

/** In-memory twin of sellableZoneWhere for zones that are already loaded. */
export function isSellableZone(venue: VenueMode, zoneId: string): boolean {
  if (venue.generalAdmission) return zoneId === venue.admissionZoneId;
  return zoneId !== venue.admissionZoneId;
}

/**
 * The zones a buyer can pick from right now, with live availability. Public readers
 * (the event page, SEO) go through here so they never show zones of the other mode.
 */
export async function loadSellableZones(
  prisma: PrismaClient,
  venueId: string,
): Promise<ZoneWithAvailability[]> {
  const venue = await prisma.venue.findUnique({
    where: { id: venueId },
    select: { generalAdmission: true, admissionZoneId: true },
  });
  if (!venue) return [];
  return loadZonesWithAvailability(prisma, venueId, sellableZoneWhere(venue));
}

type Tx = Prisma.TransactionClient | PrismaClient;

/**
 * Applies the event form's general-admission settings inside a transaction.
 * Switching the mode is refused once the event has active tickets: they belong to
 * zones of the other mode and would vanish from the page and the stats.
 */
export async function applyGeneralAdmission(
  tx: Tx,
  venueId: string,
  next: { generalAdmission?: boolean; admission?: AdmissionInput },
): Promise<void> {
  if (next.generalAdmission === undefined && next.admission === undefined) return;

  const venue = await tx.venue.findUniqueOrThrow({
    where: { id: venueId },
    select: { generalAdmission: true, admissionZoneId: true },
  });
  const enabled = next.generalAdmission ?? venue.generalAdmission;

  if (enabled !== venue.generalAdmission) {
    const activeTickets = await tx.ticket.count({
      where: { venueId, status: { in: ACTIVE_TICKET_STATUSES } },
    });
    if (activeTickets > 0) {
      throw new AppError(
        ErrorCodes.VALIDATION_ERROR,
        'Режим «без выбора мест» нельзя переключить: у мероприятия уже есть билеты',
        409,
      );
    }
  }

  let admissionZoneId = venue.admissionZoneId;
  if (next.admission) {
    admissionZoneId = await upsertAdmissionZone(tx, venueId, admissionZoneId, next.admission);
  } else if (enabled && !admissionZoneId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Укажите цену и количество билетов', 400);
  }

  await tx.venue.update({
    where: { id: venueId },
    data: { generalAdmission: enabled, admissionZoneId },
  });
}

async function upsertAdmissionZone(
  tx: Tx,
  venueId: string,
  zoneId: string | null,
  { price, capacity }: AdmissionInput,
): Promise<string> {
  if (!zoneId) {
    const zone = await tx.zone.create({
      data: { venueId, name: ADMISSION_ZONE_NAME, type: 'GENERAL', price, capacity },
      select: { id: true },
    });
    return zone.id;
  }

  // Same row lock as ticket registration, so a sale cannot slip in between the count
  // and the update and leave the zone smaller than what is already sold.
  await tx.$queryRaw`SELECT id FROM "Zone" WHERE id = ${zoneId} FOR UPDATE`;
  const sold = await tx.ticket.count({
    where: { zoneId, status: { in: ACTIVE_TICKET_STATUSES } },
  });
  if (capacity < sold) {
    throw new AppError(
      ErrorCodes.VALIDATION_ERROR,
      `Билетов не может быть меньше, чем уже продано и забронировано (${sold})`,
      409,
    );
  }
  await tx.zone.update({ where: { id: zoneId }, data: { price, capacity } });
  return zoneId;
}
