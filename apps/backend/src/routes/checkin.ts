import { Router } from 'express';
import { prisma } from '../db';
import { AppError, ErrorCodes, fail, failApp } from '../errors';
import {
  assertScopeCoversVenue,
  checkinScopeOf,
  requireCheckinAccess,
} from '../middleware/checkin-access';

/** What the door scanner needs besides the check-in itself. Works for admins and door-staff links. */
export const checkinRouter = Router();

checkinRouter.use(requireCheckinAccess);

// GET /api/checkin/session — who is scanning; a door-staff link also names its event.
checkinRouter.get('/session', async (req, res) => {
  const scope = checkinScopeOf(req);
  if (scope.kind === 'admin') {
    return res.json({ success: true, data: { kind: 'admin', name: scope.actor.name } });
  }
  try {
    const venue = await prisma.venue.findUnique({
      where: { id: scope.pass.venueId },
      select: { id: true, name: true, date: true },
    });
    if (!venue) return fail(res, 404, ErrorCodes.EVENT_NOT_FOUND, 'Мероприятие не найдено');
    return res.json({
      success: true,
      data: { kind: 'pass', label: scope.pass.label, expiresAt: scope.pass.expiresAt, venue },
    });
  } catch {
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to load the scanner session');
  }
});

// GET /api/checkin/stats?venueId= — confirmed guests and how many came. Numbers only.
checkinRouter.get('/stats', async (req, res) => {
  const venueId = typeof req.query.venueId === 'string' ? req.query.venueId : '';
  if (!venueId) return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'venueId is required');
  try {
    assertScopeCoversVenue(checkinScopeOf(req), venueId);
    const [purchased, checkedIn] = await Promise.all([
      prisma.ticket.count({ where: { venueId, status: 'CONFIRMED' } }),
      prisma.ticket.count({ where: { venueId, status: 'CONFIRMED', checkedIn: true } }),
    ]);
    return res.json({ success: true, data: { purchased, checkedIn } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to load check-in stats');
  }
});
