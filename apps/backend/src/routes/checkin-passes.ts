import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { AppError, ErrorCodes, fail, failApp } from '../errors';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { AuditActions, recordAudit } from '../services/audit';
import { createPassSecret, hashPassSecret, passExpiry } from '../services/checkin-pass';
import { loadOwnedVenue } from '../services/venue-access';

/**
 * Door-staff links of one event, managed by its owner:
 * /api/venues/:venueId/checkin-passes. The link secret is returned once, on creation.
 */
export const checkinPassesRouter = Router({ mergeParams: true });

checkinPassesRouter.use(requireAuth, requirePermission('events.edit'));

const PASS_SELECT = {
  id: true,
  label: true,
  createdAt: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
} as const;

checkinPassesRouter.get('/', async (req, res) => {
  try {
    const { venueId } = req.params as { venueId: string };
    await loadOwnedVenue(venueId, actorOf(req));
    const passes = await prisma.checkinPass.findMany({
      where: { venueId },
      select: PASS_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return res.json({ success: true, data: passes });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to load check-in links');
  }
});

const createPassSchema = z.object({
  label: z.string().trim().max(60).optional(),
});

checkinPassesRouter.post('/', async (req, res) => {
  const parsed = createPassSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return fail(res, 400, ErrorCodes.VALIDATION_ERROR, parsed.error.issues[0].message);
  }
  try {
    const { venueId } = req.params as { venueId: string };
    const actor = actorOf(req);
    await loadOwnedVenue(venueId, actor);
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: venueId }, select: { date: true, cancelled: true } });

    const expiresAt = passExpiry(venue.date);
    if (venue.cancelled || expiresAt <= new Date()) {
      return fail(res, 400, ErrorCodes.VALIDATION_ERROR, 'Мероприятие уже прошло — ссылку выдать нельзя');
    }

    const secret = createPassSecret();
    const pass = await prisma.checkinPass.create({
      data: {
        venueId,
        label: parsed.data.label || null,
        tokenHash: hashPassSecret(secret),
        createdById: actor.id,
        expiresAt,
      },
      select: PASS_SELECT,
    });
    await recordAudit({
      action: AuditActions.CHECKIN_PASS_CREATE,
      actor,
      req,
      resource: 'venue',
      resourceId: venueId,
      metadata: { passId: pass.id, label: pass.label, expiresAt: pass.expiresAt.toISOString() },
    });
    return res.status(201).json({ success: true, data: { pass, secret } });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to create a check-in link');
  }
});

checkinPassesRouter.delete('/:passId', async (req, res) => {
  try {
    const { venueId, passId } = req.params as { venueId: string; passId: string };
    const actor = actorOf(req);
    await loadOwnedVenue(venueId, actor);
    const existing = await prisma.checkinPass.findFirst({ where: { id: passId, venueId } });
    if (!existing) return fail(res, 404, ErrorCodes.NOT_FOUND, 'Ссылка не найдена');

    const pass = existing.revokedAt
      ? await prisma.checkinPass.findUniqueOrThrow({ where: { id: passId }, select: PASS_SELECT })
      : await prisma.checkinPass.update({
          where: { id: passId },
          data: { revokedAt: new Date() },
          select: PASS_SELECT,
        });
    if (!existing.revokedAt) {
      await recordAudit({
        action: AuditActions.CHECKIN_PASS_REVOKE,
        actor,
        req,
        resource: 'venue',
        resourceId: venueId,
        metadata: { passId, label: existing.label },
      });
    }
    return res.json({ success: true, data: pass });
  } catch (err) {
    if (err instanceof AppError) return failApp(res, err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to revoke the check-in link');
  }
});
