import { randomUUID } from 'crypto';
import { contactSchema } from './contacts';
import { furnitureSchema, type Furniture } from '../services/furniture';
import { seatRows } from '../services/seatRows';
import { Router } from 'express';
import { Prisma, TicketStatus } from '@prisma/client';
import multer from 'multer';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { AuditActions, recordAudit } from '../services/audit';
import { can } from '../services/permissions';
import { loadOwnedVenue, venueReadWhere, assertVenueAccess } from '../services/venue-access';
import { uploadFile } from '../services/storage';
import { generateSoonSlug, generateVenueSlug, slugify } from '../services/slug';
import { isNonZoneCell, findTableBlobs, type TableBlob } from '../services/gridCells';
import { prisma } from '../db';
import { z } from 'zod';
import { AppError, ErrorCodes, fail, failApp } from '../errors';
import { expireStaleBookings } from '../services/booking-expiry';
import { syncSeatsForZoneTables, toSeatDto } from '../services/tableSeats';
import { resolveZoneTableNumbers } from '../services/tableNumbers';
import { normalizeDescription } from '../lib/sanitizeDescription';
import { eventCutoff, upcomingVenueWhere } from '../services/afisha';
import { admissionInputSchema, applyGeneralAdmission } from '../services/general-admission';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    cb(null, ['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype));
  },
});

export const venuesRouter = Router();

venuesRouter.get('/', async (req, res) => {
  const all = req.query.all === 'true';
  const upcoming = req.query.upcoming === 'true';

  const respond = async () => {
    try {
      const ownerFilter = all ? venueReadWhere(actorOf(req)) : {};
      const venues = await prisma.venue.findMany({
        where: upcoming
          ? upcomingVenueWhere()
          : (all ? ownerFilter : upcomingVenueWhere(new Date(), true)),
        // Announced events have no date, so they go after the dated ones.
        orderBy: upcoming ? { date: { sort: 'asc', nulls: 'last' } } : { date: 'desc' },
      });
      res.json({ success: true, data: venues });
    } catch {
      res.status(500).json({ success: false, error: 'Failed to fetch venues' });
    }
  };

  // all=true also surfaces hidden/past venues — needs events.view. The default
  // and upcoming=true modes (Afisha, event pages) stay public.
  if (all) {
    await requireAuth(req, res, () => {
      if (!can(actorOf(req), 'events.view')) {
        return fail(res, 403, ErrorCodes.FORBIDDEN, 'Missing permission: events.view');
      }
      return respond();
    });
  } else {
    await respond();
  }
});

// GET /api/venues/slug-available?slug=&excludeId=  (admin: live availability check)
venuesRouter.get('/slug-available', requireAuth, requirePermission('events.create'), async (req, res) => {
  const { slug, excludeId } = req.query;
  if (!slug || typeof slug !== 'string') {
    return res.status(400).json({ success: false, error: 'slug is required' });
  }
  const normalized = slugify(slug);
  try {
    const existing = await prisma.venue.findUnique({ where: { slug: normalized } });
    const available = !existing || existing.id === excludeId;
    return res.json({ success: true, data: { slug: normalized, available } });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to check slug' });
  }
});

// GET /api/venues/by-slug/:slug  (public: resolve a venue for its event page)
venuesRouter.get('/by-slug/:slug', async (req, res) => {
  try {
    const venue = await prisma.venue.findUnique({ where: { slug: req.params.slug } });
    if (!venue || !venue.active || (venue.date && venue.date <= eventCutoff())) {
      return res.status(404).json({ success: false, error: 'Venue not found' });
    }
    return res.json({ success: true, data: venue });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch venue' });
  }
});

const CURRENCY = '₼';
const DESCRIPTION_MAX = 4000;
/** Age rating like "16+", empty string or null clears the field. */
const ageRatingSchema = z
  .union([z.string().regex(/^\d{1,2}\+$/), z.literal(''), z.null()])
  .optional();

function normalizeAgeRating(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  return value;
}

const descriptionSchema = z.string().max(DESCRIPTION_MAX).nullish();

/** Hall name / street address: trimmed, blank clears the field, undefined leaves it unchanged. */
const placeFieldSchema = z
  .string()
  .max(200)
  .nullish()
  .transform(v => (v == null ? v : v.trim() || null));

const createVenueSchema = z.object({
  active: z.boolean().optional(),
  name: z.string().min(1).max(200),
  // Required unless the event is announced as SOON (no date yet).
  date: z.string().datetime().optional(),
  soon: z.boolean().optional(),
  salesDisabled: z.boolean().optional(),
  generalAdmission: z.boolean().optional(),
  admission: admissionInputSchema.optional(),
  slug: z.string().min(1).max(100).optional(),
  contacts: contactSchema.nullish(),
  description: descriptionSchema,
  descriptionAz: descriptionSchema,
  descriptionEn: descriptionSchema,
  ageRating: ageRatingSchema,
  venueName: placeFieldSchema,
  venueAddress: placeFieldSchema,
}).refine(d => d.soon === true || d.date !== undefined, {
  message: 'Укажите дату мероприятия или отметьте SOON',
  path: ['date'],
});

venuesRouter.post('/', requireAuth, requirePermission('events.create'), async (req, res) => {
  const parsed = createVenueSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  const date = parsed.data.date !== undefined ? new Date(parsed.data.date) : null;
  const slug = parsed.data.slug
    ? slugify(parsed.data.slug)
    : date
      ? generateVenueSlug(parsed.data.name, date)
      : generateSoonSlug(parsed.data.name);
  if (!slug) {
    return res.status(400).json({ success: false, error: 'Could not derive a slug from the name' });
  }
  try {
    const venue = await prisma.$transaction(async tx => {
      const created = await tx.venue.create({
        data: {
          contacts: parsed.data.contacts ?? undefined,
          name: parsed.data.name,
          active: parsed.data.active ?? true,
          draft: parsed.data.active === false,
          date,
          soon: parsed.data.soon === true,
          salesDisabled: parsed.data.salesDisabled === true,
          currency: CURRENCY,
          slug,
          description: normalizeDescription(parsed.data.description) ?? null,
          descriptionAz: normalizeDescription(parsed.data.descriptionAz) ?? null,
          descriptionEn: normalizeDescription(parsed.data.descriptionEn) ?? null,
          ageRating: normalizeAgeRating(parsed.data.ageRating) ?? null,
          venueName: parsed.data.venueName ?? null,
          venueAddress: parsed.data.venueAddress ?? null,
          createdById: actorOf(req).id,
        },
      });
      await applyGeneralAdmission(tx, created.id, {
        generalAdmission: parsed.data.generalAdmission,
        admission: parsed.data.admission,
      });
      return tx.venue.findUniqueOrThrow({ where: { id: created.id } });
    });
    await recordAudit({
      action: AuditActions.VENUE_CREATE,
      actor: actorOf(req),
      req,
      resource: 'venue',
      resourceId: venue.id,
      metadata: { name: venue.name, slug: venue.slug },
    });
    return res.status(201).json({ success: true, data: venue });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return res.status(409).json({ success: false, error: `Slug "${slug}" is already taken` });
    }
    if (err instanceof AppError) return failApp(res, err);
    return res.status(500).json({ success: false, error: 'Failed to create venue' });
  }
});

const patchVenueSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  // null clears the date (an announced event). Setting a date later turns it into a normal event.
  date: z.string().datetime().nullable().optional(),
  soon: z.boolean().optional(),
  salesDisabled: z.boolean().optional(),
  generalAdmission: z.boolean().optional(),
  admission: admissionInputSchema.optional(),
  active: z.boolean().optional(),
  floorPlanImage: z.string().nullable().optional(),
  posterImage: z.string().nullable().optional(),
  slug: z.string().min(1).max(100).optional(),
  contacts: contactSchema.nullish(),
  description: descriptionSchema,
  descriptionAz: descriptionSchema,
  descriptionEn: descriptionSchema,
  ageRating: ageRatingSchema,
  venueName: placeFieldSchema,
  venueAddress: placeFieldSchema,
}).refine(d => Object.values(d).some(v => v !== undefined), {
  message: 'Provide name, date, soon, salesDisabled, generalAdmission, admission, active, floorPlanImage, posterImage, slug, description, descriptionAz, descriptionEn, ageRating, venueName, or venueAddress',
});

venuesRouter.patch('/:id', requireAuth, requirePermission('events.edit'), async (req, res) => {
  const parsed = patchVenueSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  const { contacts, slug, date, description, descriptionAz, descriptionEn, ageRating, generalAdmission, admission, ...rest } = parsed.data;
  const normalizedSlug = slug !== undefined ? slugify(slug) : undefined;
  if (slug !== undefined && !normalizedSlug) {
    return res.status(400).json({ success: false, error: 'Invalid slug' });
  }
  const normalizedDescription = normalizeDescription(description);
  const normalizedDescriptionAz = normalizeDescription(descriptionAz);
  const normalizedDescriptionEn = normalizeDescription(descriptionEn);
  const normalizedAgeRating = normalizeAgeRating(ageRating);
  try {
    await loadOwnedVenue(req.params.id, actorOf(req));

    // SOON and a date are mutually exclusive: an announcement has no date, and a normal
    // event must have one. Resolve the pair against the stored values when only one changes.
    let schedule: { soon?: boolean; date?: Date | null } = {};
    if (rest.soon !== undefined || date !== undefined) {
      const stored = await prisma.venue.findUniqueOrThrow({
        where: { id: req.params.id },
        select: { soon: true, date: true },
      });
      const nextDate = date === undefined ? stored.date : date === null ? null : new Date(date);
      const nextSoon = rest.soon ?? (date ? false : stored.soon);
      if (!nextSoon && !nextDate) {
        return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Укажите дату мероприятия или отметьте SOON');
      }
      schedule = { soon: nextSoon, date: nextSoon ? null : nextDate };
    }

    const venue = await prisma.$transaction(async tx => {
      const [current] = await tx.$queryRaw<{date: Date | null; cancelled: boolean; draft: boolean}[]>`SELECT date, cancelled, draft FROM "Venue" WHERE id = ${req.params.id} FOR UPDATE`;
      if (!current) throw new AppError(ErrorCodes.NOT_FOUND, 'Мероприятие не найдено', 404);
      if (current.cancelled || (!current.draft && current.date && current.date <= eventCutoff())) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Мероприятие в архиве', 409);
      }
      const nextDate = schedule.date === undefined ? current.date : schedule.date;
      if (current.draft && rest.active && nextDate && nextDate <= eventCutoff()) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'Обновите дату перед публикацией', 409);
      }
      await applyGeneralAdmission(tx, req.params.id, { generalAdmission, admission });
      return tx.venue.update({
        where: { id: req.params.id },
        data: {
          contacts: contacts === null ? Prisma.DbNull : contacts,
          ...rest,
          ...(rest.active && { draft: false }),
          ...schedule,
          ...(normalizedSlug !== undefined && { slug: normalizedSlug }),
          ...(normalizedDescription !== undefined && { description: normalizedDescription }),
          ...(normalizedDescriptionAz !== undefined && { descriptionAz: normalizedDescriptionAz }),
          ...(normalizedDescriptionEn !== undefined && { descriptionEn: normalizedDescriptionEn }),
          ...(normalizedAgeRating !== undefined && { ageRating: normalizedAgeRating }),
        },
      });
    });
    return res.json({ success: true, data: venue });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      return res.status(409).json({ success: false, error: `Slug "${normalizedSlug}" is already taken` });
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      return res.status(404).json({ success: false, error: 'Venue not found' });
    }
    if (err instanceof AppError) return failApp(res, err);
    console.error('[venues.patch]', err);
    return res.status(500).json({ success: false, error: 'Failed to update venue' });
  }
});

// Copy the room and its numbering without carrying sales, links or visitor data over.
venuesRouter.post('/:id/duplicate', requireAuth, requirePermission('events.create'), requirePermission('events.edit'), async (req,res,next) => {
  try {
    const actor = actorOf(req);
    await loadOwnedVenue(req.params.id, actor);
    const copy = await prisma.$transaction(async tx => {
      const source = await tx.venue.findUniqueOrThrow({
        where: { id: req.params.id },
        include: { zones: { include: { tables: true, seats: true } } },
      });
      const draft = await tx.venue.create({ data: {
        name: source.name, slug: generateSoonSlug(source.name), active: false, draft: true, soon: true,
        createdById: actor.id, salesDisabled: source.salesDisabled, currency: source.currency,
        venueName: source.venueName, venueAddress: source.venueAddress, ageRating: source.ageRating,
        description: source.description, descriptionAz: source.descriptionAz, descriptionEn: source.descriptionEn,
        contacts: source.contacts ?? undefined, posterImage: source.posterImage, floorPlanImage: source.floorPlanImage,
      } });
      const ids = new Map<string,string>();
      for (const zone of source.zones) {
        const { tables, seats, ...fields } = zone;
        const created = await tx.zone.create({ data: { ...fields, id: undefined, venueId: draft.id } });
        ids.set(zone.id, created.id);
        const tableIds = new Map(tables.map(t => [t.id, randomUUID()]));
        if (tables.length) await tx.zoneTable.createMany({
          data: tables.map(t => ({ ...t, id: tableIds.get(t.id), zoneId: created.id })),
        });
        if (seats.length) await tx.seat.createMany({
          data: seats.map(s => ({ ...s, id: undefined, zoneId: created.id, tableId: s.tableId ? tableIds.get(s.tableId) : null })),
        });
      }
      const layout = source.gridLayout as { cells: string[][] } | null;
      return tx.venue.update({ where: { id: draft.id }, data: {
        generalAdmission: source.generalAdmission,
        admissionZoneId: source.admissionZoneId ? ids.get(source.admissionZoneId) : null,
        gridLayout: layout ? { ...layout, cells: layout.cells.map(row => row.map(cell => ids.get(cell) ?? cell)) } : undefined,
      } });
    });
    await recordAudit({ action: AuditActions.VENUE_CREATE, actor, req, resource: 'venue', resourceId: copy.id, metadata: { source: req.params.id } });
    res.status(201).json({ success:true, data:copy });
  } catch (err) {
    if (err instanceof AppError) return failApp(res,err);
    next(err);
  }
});

venuesRouter.delete('/:id/draft', requireAuth, requirePermission('events.edit'), async (req, res, next) => {
  try {
    const actor = actorOf(req);
    const id = req.params.id;
    await loadOwnedVenue(id, actor);
    const deleted = await prisma.venue.deleteMany({
      where: { id, draft: true, active: false, cancelled: false, tickets: { none: {} }, guestLinks: { none: {} } },
    });
    if (!deleted.count) {
      return fail(res, 409, ErrorCodes.VALIDATION_ERROR, 'Удалить можно только черновик без билетов и гостевых ссылок');
    }
    await recordAudit({ action: AuditActions.VENUE_DELETE, actor, resource: 'venue', resourceId: id, req });
    res.json({ success: true, data: { id } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    next(err);
  }
});

venuesRouter.post('/:id/cancel', requireAuth, requirePermission('events.edit'), async (req, res) => {
  try {
    const actor = actorOf(req);
    const id = req.params.id;
    await loadOwnedVenue(id, actor);
    const venue = await prisma.venue.update({ where: { id }, data: { active: false, draft: false, cancelled: true } });
    await recordAudit({ action: AuditActions.CANCEL, actor, resource: 'venue', resourceId: id, req });
    res.json({ success: true, data: venue });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Ошибка отмены');
  }
});

// PUT /api/venues/:id/grid-layout
const gridLayoutSchema = z.object({
  furniture: z.array(furnitureSchema).max(5000).optional(),
  rows: z.number().int().min(1).max(100),
  cols: z.number().int().min(1).max(100),
  cells: z.array(z.array(z.string())),
  rowNumbering: z.boolean().optional(),
  // Optional so a client that only moves the grid keeps auto-numbering.
  // When present, each entry is the venue number of the table whose
  // top-left cell is (row, col).
  tableNumbers: z.array(z.object({
    zoneId: z.string().min(1).max(64),
    row: z.number().int().min(0).max(99),
    col: z.number().int().min(0).max(99),
    number: z.number().int().min(1).max(9999),
  })).max(5000).optional(),
});

const ACTIVE_TICKET_STATUSES: TicketStatus[] = ['BOOKED', 'PENDING', 'CONFIRMED'];

class GridConflictError extends AppError {
  constructor(message: string, code: string = ErrorCodes.VALIDATION_ERROR) {
    super(code, message, 409);
    this.name = 'GridConflictError';
  }
}

venuesRouter.put('/:id/grid-layout', requireAuth, requirePermission('events.edit'), async (req, res) => {
  const parsed = gridLayoutSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ success: false, error: parsed.error.issues[0].message });
  }
  const { rows, cols, cells, tableNumbers: tableNumberInputs = [] } = parsed.data;
  const venueId = req.params.id;

  if (cells.length !== rows || cells.some(row => row.length !== cols)) {
    return res.status(400).json({ success: false, error: 'cells dimensions must match rows/cols' });
  }

  const [existingVenue, zones] = await Promise.all([
    prisma.venue.findUnique({ where: { id: venueId }, select: { gridLayout: true, createdById: true } }),
    // The general-admission zone is never drawn on the grid.
    prisma.zone.findMany({ where: { venueId, admissionOf: null } }),
  ]);
  if (!existingVenue) {
    return res.status(404).json({ success: false, error: 'Venue not found' });
  }
  try {
    assertVenueAccess(actorOf(req), existingVenue.createdById);
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    throw err;
  }
  const zoneById = new Map(zones.map(z => [z.id, z]));

  const usedZoneIds = new Set<string>();
  for (const row of cells) {
    for (const cell of row) {
      if (isNonZoneCell(cell)) continue;
      const zone = zoneById.get(cell);
      if (!zone) {
        return res.status(400).json({ success: false, error: `Unknown zone id in grid: ${cell}` });
      }
      usedZoneIds.add(cell);
    }
  }

  // A zone is only "grid-managed" if it's painted now, or was painted in the
  // previously saved layout — zones with seats from the old row/section
  // generator (ZoneConfigurator) never appear in any gridLayout and must be
  // left untouched here.
  const previouslyGridZoneIds = new Set<string>();
  const previousLayout = existingVenue.gridLayout as { cells?: string[][]; furniture?: Furniture[]; rowNumbering?: boolean } | null;
  if (previousLayout?.cells) {
    for (const row of previousLayout.cells) {
      for (const cell of row) {
        if (!isNonZoneCell(cell)) previouslyGridZoneIds.add(cell);
      }
    }
  }

  const seatedZoneIds = new Set<string>();
  const tableZoneIds = new Set<string>();
  for (const id of usedZoneIds) {
    const type = zoneById.get(id)!.type;
    if (type === 'SEATED') seatedZoneIds.add(id);
    if (type === 'TABLE') tableZoneIds.add(id);
  }
  for (const id of previouslyGridZoneIds) {
    const zone = zoneById.get(id);
    if (zone?.type === 'SEATED') seatedZoneIds.add(id);
    if (zone?.type === 'TABLE') tableZoneIds.add(id);
  }

  const anchor = (t: { row: number; col: number }) => `${t.row}-${t.col}`;
  const previous = new Map(previousLayout?.furniture?.map(t => [anchor(t), t]));
  const requested = parsed.data.furniture ?? [...previous.values()].filter(t =>
    previousLayout?.cells?.[t.row]?.[t.col] === cells[t.row]?.[t.col]);
  const configs = new Map(requested.map(t => [anchor(t), t]));
  const furniture: Furniture[] = [];
  const tablesByZone = new Map<string, TableBlob[]>();
  for (const id of tableZoneIds) {
    const zone = zoneById.get(id)!;
    if (!zone.tableChairs || !zone.tableShape) {
      return res.status(400).json({
        success: false,
        error: `Zone "${zone.name}" has no chairs-per-table/shape configured`,
      });
    }
    const blobs = findTableBlobs(cells, rows, cols, id, requested);
    if (blobs === null) {
      return res.status(400).json({
        success: false,
        error: `Zone "${zone.name}": tables must be painted as solid rectangles`,
      });
    }
    tablesByZone.set(id, blobs);
    for (const blob of blobs) {
      const config = configs.get(anchor(blob));
      if (config) furniture.push(config);
    }
  }
  if (parsed.data.furniture && furniture.length !== requested.length) {
    return res.status(400).json({ success: false, error: 'Проверьте расположение столов на схеме' });
  }

  for (const entry of tableNumberInputs) {
    const zone = zoneById.get(entry.zoneId);
    if (!zone || zone.type !== 'TABLE') {
      return res.status(400).json({
        success: false,
        error: 'Номер указан для зоны, которой нет на схеме',
      });
    }
  }

  try {
    const result = await prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT id FROM "Venue" WHERE id = ${venueId} FOR UPDATE`;
      const current = await tx.venue.findUniqueOrThrow({ where: { id: venueId }, select: { gridLayout: true } });
      if (JSON.stringify(current.gridLayout) !== JSON.stringify(previousLayout)) throw new GridConflictError('Схема изменилась. Обновите страницу.');
      const rowNumbering = parsed.data.rowNumbering ?? previousLayout?.rowNumbering ?? false;
      const labels = rowNumbering ? seatRows(cells, seatedZoneIds) : null;
      for (const zoneId of seatedZoneIds) {
        const zone = zoneById.get(zoneId)!;
        const desired = new Set<string>();
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < cols; c++) {
            if (cells[r][c] === zoneId) desired.add(`${r}-${c}`);
          }
        }

        const existingSeats = await tx.seat.findMany({
          where: { zoneId, sectionIndex: 0 },
          include: {
            tickets: { where: { status: { in: ACTIVE_TICKET_STATUSES } }, select: { status: true } },
          },
        });
        const existingByKey = new Map(existingSeats.map(s => [`${s.row}-${s.posInSection}`, s]));

        const toRemove = existingSeats.filter(s => !desired.has(`${s.row}-${s.posInSection}`));
        const blocked = toRemove.find(s => s.tickets.length > 0);
        if (blocked) {
          throw new GridConflictError(
            `Zone "${zone.name}": seat at row ${blocked.row + 1}, col ${blocked.posInSection + 1} is booked and cannot be removed`,
            ErrorCodes.SEAT_ALREADY_BOOKED,
          );
        }

        if (toRemove.length > 0) {
          await tx.seat.deleteMany({ where: { id: { in: toRemove.map(s => s.id) } } });
        }

        for (const seat of existingSeats) {
          if (!desired.has(`${seat.row}-${seat.posInSection}`)) continue;
          const label = labels?.[seat.row][seat.posInSection];
          if (seat.rowNumber == label?.rowNumber && seat.numberInRow == label?.numberInRow) continue;
          if (seat.tickets.length) {
            throw new GridConflictError('Нельзя менять ряд или номер уже забронированного места.');
          }
          await tx.seat.update({
            where: { id: seat.id },
            data: label ?? { rowNumber: null, numberInRow: null },
          });
        }

        const toAdd = [...desired]
          .filter(key => !existingByKey.has(key))
          .map(key => {
            const [r, c] = key.split('-').map(Number);
            return { row: r, posInSection: c };
          })
          .sort((a, b) => a.row - b.row || a.posInSection - b.posInSection);

        if (toAdd.length > 0) {
          let counter = existingSeats.reduce((m, s) => Math.max(m, s.number), 0) + 1;
          await tx.seat.createMany({
            data: toAdd.map(({ row, posInSection }) => ({
              zoneId, number: counter++, row, sectionIndex: 0, posInSection,
              ...labels?.[row][posInSection],
            })),
          });
        }

        await tx.zone.update({ where: { id: zoneId }, data: { capacity: desired.size } });
      }

      for (const zoneId of tableZoneIds) {
        const zone = zoneById.get(zoneId)!;
        const chairCount = zone.tableChairs!;
        const settings = (blob: { row: number; col: number }) => {
          const config = configs.get(anchor(blob));
          return { shape: config?.shape ?? zone.tableShape!, chairCount: config?.slots.length ?? chairCount };
        };
        const desiredBlobs = tablesByZone.get(zoneId)!;
        const desiredByAnchor = new Map(desiredBlobs.map(b => [`${b.row}-${b.col}`, b]));

        // Only diff grid-placed tables (row/col set) — tables from the old
        // bulk "generate tables" flow (row/col null) are left untouched.
        const allZoneTables = await tx.zoneTable.findMany({
          where: { zoneId },
          include: { tickets: { where: { status: { in: ACTIVE_TICKET_STATUSES } }, select: { status: true } } },
        });
        const gridTables = allZoneTables.filter(t => t.row !== null && t.col !== null);
        const existingByAnchor = new Map(gridTables.map(t => [`${t.row}-${t.col}`, t]));

        const toRemove = gridTables.filter(t => !desiredByAnchor.has(`${t.row}-${t.col}`));
        const blockedRemove = toRemove.find(t => t.tickets.length > 0);
        if (blockedRemove) {
          throw new GridConflictError(
            `Zone "${zone.name}": table at row ${blockedRemove.row! + 1}, col ${blockedRemove.col! + 1} has active tickets and cannot be removed`,
          );
        }

        const toKeep = gridTables.filter(t => desiredByAnchor.has(`${t.row}-${t.col}`));
        for (const t of toKeep) {
          if (!t.tickets.length) continue;
          const key = `${t.row}-${t.col}`;
          const before = previous.get(key);
          const after = configs.get(key);
          if (t.tickets.length > (after?.slots.length ?? chairCount)) {
            throw new GridConflictError('Недостаточно мест для действующих билетов', ErrorCodes.TABLE_CAPACITY_EXCEEDED);
          }
          if ((before || after) && (!before || !after || before.shape !== after.shape ||
              JSON.stringify(before.groups) !== JSON.stringify(after.groups) || before.turn !== after.turn || before.slots.some((slot, i) => after.slots[i] !== slot))) {
            throw new GridConflictError(`Стол № ${t.number} уже забронирован. Нельзя менять существующие места.`);
          }
        }

        if (toRemove.length > 0) {
          await tx.zoneTable.deleteMany({ where: { id: { in: toRemove.map(t => t.id) } } });
        }

        const resolvedNumbers = resolveZoneTableNumbers({
          zoneName: zone.name,
          chairCount,
          blobs: desiredBlobs,
          keptNumberByAnchor: new Map(toKeep.map(t => [`${t.row}-${t.col}`, t.number])),
          // Off-grid tables (legacy bulk generator) are not part of this diff
          // but still own their number inside the zone.
          reserved: allZoneTables
            .filter(t => t.row === null || t.col === null)
            .map(t => ({ number: t.number, chairCount: t.chairCount })),
          // Removed tables free their number for an explicit assignment, but
          // a table the admin did not number still continues past the old max.
          numberFloor: allZoneTables.map(t => t.number),
          assignments: tableNumberInputs
            .filter(entry => entry.zoneId === zoneId)
            .map(({ row, col, number }) => ({ row, col, number })),
        });

        for (const table of toKeep) {
          const blob = desiredByAnchor.get(`${table.row}-${table.col}`)!;
          const { chairCount, shape } = settings(blob);
          if (
            table.chairCount !== chairCount || table.shape !== shape ||
            table.rows !== blob.rows || table.cols !== blob.cols
          ) {
            await tx.zoneTable.update({
              where: { id: table.id },
              data: { chairCount, shape, rows: blob.rows, cols: blob.cols },
            });
          }
        }

        // Unique (zoneId, number) forbids writing the final numbers in place
        // when two tables swap or one takes a number the other still holds.
        const toRenumber = toKeep.filter(t => resolvedNumbers.get(`${t.row}-${t.col}`) !== t.number);
        if (toRenumber.length > 0) {
          for (let i = 0; i < toRenumber.length; i++) {
            await tx.zoneTable.update({
              where: { id: toRenumber[i].id },
              data: { number: -(i + 1) },
            });
          }
          for (const table of toRenumber) {
            await tx.zoneTable.update({
              where: { id: table.id },
              data: { number: resolvedNumbers.get(`${table.row}-${table.col}`)! },
            });
          }
        }

        const toAdd = desiredBlobs
          .filter(b => !existingByAnchor.has(`${b.row}-${b.col}`))
          .sort((a, b) => a.row - b.row || a.col - b.col);

        if (toAdd.length > 0) {
          await tx.zoneTable.createMany({
            data: toAdd.map(b => ({
              zoneId,
              number: resolvedNumbers.get(`${b.row}-${b.col}`)!,
              ...settings(b),
              row: b.row,
              col: b.col,
              rows: b.rows,
              cols: b.cols,
            })),
          });
        }

        await tx.zone.update({ where: { id: zoneId }, data: { capacity: desiredBlobs.reduce((sum, b) => sum + settings(b).chairCount, 0) } });
        await syncSeatsForZoneTables(tx, zoneId, { renumber: toRenumber.length > 0 });
      }

      const venue = await tx.venue.update({
        where: { id: venueId },
        data: { gridLayout: { rows, cols, cells, ...(furniture.length && { furniture }), ...(rowNumbering && { rowNumbering }) } },
      });
      const updatedZones = await tx.zone.findMany({ where: { venueId }, orderBy: { sortOrder: 'asc' } });

      return { venue, zones: updatedZones };
    });

    return res.json({ success: true, data: result });
  } catch (err) {
    if (err instanceof AppError) {
      return failApp(res, err);
    }
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2025') {
      return res.status(404).json({ success: false, error: 'Venue not found' });
    }
    console.error('[grid-layout] error:', err);
    return res.status(500).json({ success: false, error: 'Failed to save grid layout' });
  }
});

// req.params.id ends up in a filesystem path below (posters/floorplans/<id>/...) —
// pin it to the shape a real cuid always has before it ever touches a path,
// instead of trusting whatever was in the URL segment.
const VENUE_ID_PATTERN = /^[a-z0-9]{20,32}$/;

// Extension from the upload's mimetype (a small, server-controlled set —
// multer's fileFilter above already restricts it to these three), not from
// the client-supplied original filename.
const IMAGE_EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

// POST /api/venues/:id/upload-floor-plan
venuesRouter.post('/:id/upload-floor-plan', requireAuth, requirePermission('events.edit'), upload.single('floorPlan'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No file uploaded' });
  }
  if (!VENUE_ID_PATTERN.test(req.params.id)) {
    return res.status(400).json({ success: false, error: 'Invalid venue id' });
  }
  try {
    await loadOwnedVenue(req.params.id, actorOf(req));
    const ext = IMAGE_EXT_BY_MIME[req.file.mimetype] ?? 'bin';
    const key = `floorplans/${req.params.id}/${Date.now()}.${ext}`;
    const url = await uploadFile(req.file.buffer, key, req.file.mimetype);
    const venue = await prisma.venue.update({
      where: { id: req.params.id },
      data: { floorPlanImage: url },
    });
    return res.json({ success: true, data: venue });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    console.error('[upload-floor-plan]', err);
    return res.status(500).json({ success: false, error: 'Failed to upload floor plan' });
  }
});

// POST /api/venues/:id/upload-poster
venuesRouter.post('/:id/upload-poster', requireAuth, requirePermission('events.edit'), upload.single('poster'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: 'No file uploaded' });
  }
  if (!VENUE_ID_PATTERN.test(req.params.id)) {
    return res.status(400).json({ success: false, error: 'Invalid venue id' });
  }
  try {
    await loadOwnedVenue(req.params.id, actorOf(req));
    const ext = IMAGE_EXT_BY_MIME[req.file.mimetype] ?? 'bin';
    const key = `posters/${req.params.id}/${Date.now()}.${ext}`;
    const url = await uploadFile(req.file.buffer, key, req.file.mimetype);
    const venue = await prisma.venue.update({
      where: { id: req.params.id },
      data: { posterImage: url },
    });
    return res.json({ success: true, data: venue });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    console.error('[upload-poster]', err);
    return res.status(500).json({ success: false, error: 'Failed to upload poster' });
  }
});

// GET /api/venues/:id/grid-data
// Seats and tables for every SEATED/TABLE zone of this venue in one call —
// the buyer's grid map used to fetch these one zone at a time (N+1), same
// shape as zones.ts's per-zone /seats and /tables, just batched by venueId.
venuesRouter.get('/:id/grid-data', async (req, res) => {
  try {
    await expireStaleBookings(prisma);

    const zones = await prisma.zone.findMany({
      where: { venueId: req.params.id },
      select: { id: true, type: true },
    });
    const seatedZoneIds = zones.filter(z => z.type === 'SEATED').map(z => z.id);
    const tableZoneIds = zones.filter(z => z.type === 'TABLE').map(z => z.id);

    const [seats, tables, tableSeats] = await Promise.all([
      seatedZoneIds.length > 0
        ? prisma.seat.findMany({
            where: { zoneId: { in: seatedZoneIds } },
            orderBy: [{ row: 'asc' }, { sectionIndex: 'asc' }, { posInSection: 'asc' }],
            include: {
              tickets: {
                select: { id: true, status: true },
                where: { status: { in: ACTIVE_TICKET_STATUSES } },
                take: 1,
              },
            },
          })
        : Promise.resolve([]),
      tableZoneIds.length > 0
        ? prisma.zoneTable.findMany({
            where: { zoneId: { in: tableZoneIds } },
            orderBy: { number: 'asc' },
            include: {
              _count: { select: { tickets: { where: { status: { in: ACTIVE_TICKET_STATUSES } } } } },
            },
          })
        : Promise.resolve([]),
      tableZoneIds.length > 0
        ? prisma.seat.findMany({
            where: { zoneId: { in: tableZoneIds }, tableId: { not: null } },
            orderBy: [{ tableId: 'asc' }, { posInSection: 'asc' }],
            include: {
              tickets: {
                select: { id: true },
                where: { status: { in: ACTIVE_TICKET_STATUSES } },
                take: 1,
              },
            },
          })
        : Promise.resolve([]),
    ]);

    const seatsByTable = new Map<string, ReturnType<typeof toSeatDto>[]>();
    for (const seat of tableSeats) {
      if (!seat.tableId) continue;
      const list = seatsByTable.get(seat.tableId) ?? [];
      list.push(toSeatDto(seat));
      seatsByTable.set(seat.tableId, list);
    }

    return res.json({
      success: true,
      data: {
        seats: seats.map(s => toSeatDto(s)),
        tables: tables.map(t => ({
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
          seats: seatsByTable.get(t.id) ?? [],
        })),
      },
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Failed to fetch grid data' });
  }
});
