import { Router } from 'express';
import { Prisma, TicketStatus, TableShape } from '@prisma/client';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { loadOwnedVenue } from '../services/venue-access';
import { expireStaleBookings } from '../services/booking-expiry';
import { prisma } from '../db';
import { z } from 'zod';
import { AppError, ErrorCodes, fail, failApp, failZod } from '../errors';
import { tableFootprint } from '../services/tableFootprint';
import { syncTableSeats, toSeatDto } from '../services/tableSeats';
import { loadSellableZones } from '../services/general-admission';

export const zonesRouter = Router();

/** The general-admission zone belongs to the event form (venues PATCH), not to the zone editor. */
function admissionZoneLocked(): AppError {
  return new AppError(
    ErrorCodes.VALIDATION_ERROR,
    'Цена и количество входных билетов меняются в форме мероприятия',
    409,
  );
}

// GET /api/zones?venueId=xxx
zonesRouter.get('/', async (req, res) => {
  const { venueId } = req.query;
  if (!venueId || typeof venueId !== 'string') {
    return res.status(400).json({ success: false, error: 'venueId is required' });
  }

  try {
    await expireStaleBookings(prisma);

    const zonesWithAvailability = await loadSellableZones(prisma, venueId);

    return res.json({ success: true, data: zonesWithAvailability });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch zones' });
  }
});
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const depositFields = {
  depositMode: z.enum(['NONE', 'PERSON', 'TABLE', 'WHOLE']).optional(),
  depositAmount: z.number().min(0).max(1000000).multipleOf(0.01).optional(),
  depositNote: z.string().trim().max(300).optional(),
};

function checkDeposit(zone: { type?: string; depositMode?: string; depositAmount?: number }) {
  if (!zone.depositMode || zone.depositMode === 'NONE') return;
  if (!zone.depositAmount || (zone.depositMode !== 'PERSON' && zone.type !== 'TABLE')) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Проверьте сумму депозита и тип зоны', 400);
  }
}

const createZoneSchema = z.object({
  ...depositFields,
  venueId: z.string().min(1),
  name: z.string().min(1).max(200),
  price: z.number().positive(),
  capacity: z.number().int().positive(),
  sortOrder: z.number().int().default(0),
  type: z.enum(['GENERAL', 'SEATED', 'TABLE']).default('GENERAL'),
  color: hexColor.nullable().optional(),
  tableChairs: z.number().int().positive().nullable().optional(),
  tableShape: z.enum(['ROUND', 'RECT', 'SOFA', 'SQUARE']).nullable().optional(),
}).refine(d => d.tableShape !== 'SQUARE' || (d.tableChairs ?? 0) <= 4, {
  message: 'За квадратным столом максимум четыре места',
  path: ['tableChairs'],
}).refine(d => d.type !== 'TABLE' || !!d.tableChairs, {
  message: 'tableChairs is required for TABLE zones',
  path: ['tableChairs'],
}).refine(d => d.type !== 'TABLE' || !!d.tableShape, {
  message: 'tableShape is required for TABLE zones',
  path: ['tableShape'],
});

zonesRouter.post('/', requireAuth, requirePermission('events.edit'), async (req, res) => {
  const parsed = createZoneSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  try {
    await loadOwnedVenue(parsed.data.venueId, actorOf(req));
    checkDeposit(parsed.data);
    const zone = await prisma.zone.create({ data: parsed.data });
    return res.status(201).json({ success: true, data: zone });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return res.status(500).json({ success: false, error: 'Failed to create zone' });
  }
});

const updateZoneSchema = z.object({
  ...depositFields,
  name: z.string().min(1).max(200).optional(),
  price: z.number().positive().optional(),
  capacity: z.number().int().positive().optional(),
  sortOrder: z.number().int().optional(),
  type: z.enum(['GENERAL', 'SEATED', 'TABLE']).optional(),
  color: hexColor.nullable().optional(),
  tableChairs: z.number().int().positive().nullable().optional(),
  tableShape: z.enum(['ROUND', 'RECT', 'SOFA', 'SQUARE']).nullable().optional(),
});

zonesRouter.put('/:id', requireAuth, requirePermission('events.edit'), async (req, res) => {
  const parsed = updateZoneSchema.safeParse(req.body);
  if (!parsed.success) {
    return failZod(res, parsed.error);
  }
  const ACTIVE_TICKET_STATUSES: TicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];
  try {
    const existingZone = await prisma.zone.findUnique({
      where: { id: req.params.id },
      select: { venueId: true, admissionOf: { select: { id: true } } },
    });
    if (!existingZone) {
      throw new AppError(ErrorCodes.ZONE_NOT_FOUND, 'Zone not found', 404);
    }
    await loadOwnedVenue(existingZone.venueId, actorOf(req));
    if (existingZone.admissionOf) throw admissionZoneLocked();

    const result = await prisma.$transaction(async tx => {
      const existing = await tx.zone.findUnique({ where: { id: req.params.id } });
      if (!existing) {
        throw new AppError(ErrorCodes.ZONE_NOT_FOUND, 'Zone not found', 404);
      }

      checkDeposit({ ...existing, ...parsed.data });
      const nextChairs = parsed.data.tableChairs !== undefined
        ? parsed.data.tableChairs
        : existing.tableChairs;
      const nextShape = (parsed.data.tableShape !== undefined
        ? parsed.data.tableShape
        : existing.tableShape) as TableShape | null;
      const tableConfigChanged = existing.type === 'TABLE' && (
        (parsed.data.tableChairs !== undefined && parsed.data.tableChairs !== existing.tableChairs) ||
        (parsed.data.tableShape !== undefined && parsed.data.tableShape !== existing.tableShape)
      );

      if (tableConfigChanged) {
        if (nextShape === 'SQUARE' && nextChairs && nextChairs > 4) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'За квадратным столом максимум четыре места', 400);
        }
        if (!nextChairs || !nextShape) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'tableChairs and tableShape are required for TABLE zones', 400);
        }
        const venue = await tx.venue.findUnique({ where: { id: existing.venueId }, select: { gridLayout: true } });
        const layout = venue?.gridLayout as { cells: string[][]; furniture?: { row: number; col: number }[] } | null;
        if (layout?.furniture?.some(t => layout.cells[t.row]?.[t.col] === existing.id)) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Измените каждый стол отдельно на схеме', 409);
        }
        const tables = await tx.zoneTable.findMany({
          where: { zoneId: existing.id },
          include: {
            tickets: { where: { status: { in: ACTIVE_TICKET_STATUSES } }, select: { id: true } },
          },
        });
        const blocked = tables.find(t => t.tickets.length > nextChairs);
        if (blocked) {
          throw new AppError(
            ErrorCodes.TABLE_CAPACITY_EXCEEDED,
            `Table ${blocked.number} has ${blocked.tickets.length} active ticket(s) and cannot be reduced to ${nextChairs} chairs`,
            409,
          );
        }
        const footprint = tableFootprint(nextShape, nextChairs);
        for (const table of tables) {
          const updated = await tx.zoneTable.update({
            where: { id: table.id },
            data: {
              chairCount: nextChairs,
              shape: nextShape,
              rows: footprint.rows,
              cols: footprint.cols,
            },
          });
          await syncTableSeats(tx, updated);
        }
        parsed.data.capacity = tables.length * nextChairs;
      }

      const zone = await tx.zone.update({
        where: { id: req.params.id },
        data: parsed.data,
      });
      return zone;
    });
    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof AppError) {
      return failApp(res, err);
    }
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to update zone');
  }
});

zonesRouter.delete('/:id', requireAuth, requirePermission('events.edit'), async (req, res) => {
  try {
    const existing = await prisma.zone.findUnique({
      where: { id: req.params.id },
      select: { venueId: true, admissionOf: { select: { id: true } } },
    });
    if (!existing) {
      throw new AppError(ErrorCodes.ZONE_NOT_FOUND, 'Zone not found', 404);
    }
    await loadOwnedVenue(existing.venueId, actorOf(req));
    if (existing.admissionOf) throw admissionZoneLocked();
    await prisma.zone.delete({ where: { id: req.params.id } });
    return res.json({ success: true, data: { deleted: true } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2003') {
      return res.status(409).json({ success: false, error: 'Cannot delete zone: tickets already exist for it' });
    }
    return res.status(500).json({ success: false, error: 'Failed to delete zone' });
  }
});

// GET /api/zones/:id/seats
zonesRouter.get('/:id/seats', async (req, res) => {
  try {
    await expireStaleBookings(prisma);

    const seats = await prisma.seat.findMany({
      where: { zoneId: req.params.id },
      orderBy: [{ row: 'asc' }, { sectionIndex: 'asc' }, { posInSection: 'asc' }],
      include: {
        tickets: {
          select: { id: true, status: true },
          where: { status: { in: ['BOOKED', 'PENDING', 'CONFIRMED'] } },
          take: 1,
        },
      },
    });
    const data = seats.map(s => toSeatDto(s));
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch seats' });
  }
});

// GET /api/zones/:id/tables
zonesRouter.get('/:id/tables', async (req, res) => {
  try {
    await expireStaleBookings(prisma);

    const tables = await prisma.zoneTable.findMany({
      where: { zoneId: req.params.id },
      orderBy: { number: 'asc' },
      include: {
        _count: {
          select: {
            tickets: { where: { status: { in: ['BOOKED', 'PENDING', 'CONFIRMED'] } } },
          },
        },
        seats: {
          orderBy: { posInSection: 'asc' },
          include: {
            tickets: {
              select: { id: true },
              where: { status: { in: ['BOOKED', 'PENDING', 'CONFIRMED'] } },
              take: 1,
            },
          },
        },
      },
    });
    const data = tables.map(t => ({
      id: t.id,
      zoneId: t.zoneId,
      number: t.number,
      shape: t.shape,
      chairCount: t.chairCount,
      row: t.row,
      col: t.col,
      rows: t.rows,
      cols: t.cols,
      occupied: t._count.tickets,
      available: t.chairCount - t._count.tickets,
      seats: t.seats.map(s => toSeatDto(s)),
    }));
    return res.json({ success: true, data });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch tables' });
  }
});
