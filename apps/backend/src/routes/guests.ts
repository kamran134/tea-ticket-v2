import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';
import { loadOwnedVenue } from '../services/venue-access';
import { AppError, failApp } from '../errors';
import { createPassSecret, hashPassSecret, passExpiry } from '../services/checkin-pass';
import { guestReport } from '../services/guest-report';
import { recordAudit, AuditActions } from '../services/audit';

export const guestRouter = Router();
const options = z.object({ format: z.enum(['xlsx','pdf']), bookings: z.boolean(), label: z.string().trim().max(80).optional() });
const issue = options.extend({ label: z.string().trim().max(80), expiresAt: z.string().datetime().optional() });
const select = { id: true, label: true, expiresAt: true, revokedAt: true, format: true, bookings: true };
function error(res: Response, message = 'Ссылка недействительна или истекла') {
  return res.status(400).json({ success: false, error: message });
}
async function download(req: Request, res: Response, venue: {id: string; name: string; date: Date | null},
  config: {format: string; bookings: boolean; label?: string}, linkId?: string) {
  const file = await guestReport(venue, config.bookings, config.format);
  await recordAudit({ actor: linkId ? { email: 'guest-link' } : actorOf(req), action: AuditActions.EXPORT,
    req, resource: 'venue', resourceId: venue.id, metadata: { linkId: linkId ?? null, format: config.format } });
  const recipient = config.label?.replace(/[^\p{L}\p{M}\p{N} ._()-]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^[. ]+|[. ]+$/g, '');
  const stamp = new Date().toLocaleString('ru-RU', {
    timeZone: 'Asia/Baku', dateStyle: 'short', timeStyle: 'medium',
  }).replace(', ', '_').replace(/:/g, '-');
  const filename = (recipient || 'Список гостей') + '_' + stamp + '.' + config.format;
  res.set('Cache-Control', 'private, no-store')
    .set('Access-Control-Expose-Headers', 'Content-Disposition')
    .attachment('guests.' + config.format)
    .set('Content-Disposition', "attachment; filename=\"guests." + config.format + "\"; filename*=UTF-8''" + encodeURIComponent(filename))
    .send(file);
}
guestRouter.post('/download', async (req,res,next) => {
  try {
    const token = req.body?.token;
    if (typeof token !== 'string' || token.length !== 43) return error(res);
    const link = await prisma.guestLink.findUnique({ where: { tokenHash: hashPassSecret(token) },
      include: { venue: { select: { id: true, name: true, date: true, cancelled: true } } } });
    const now = new Date();
    if (!link || link.revokedAt || link.expiresAt <= now || link.venue.cancelled ||
        !link.venue.date || passExpiry(link.venue.date) <= now) return error(res);
    await download(req,res,link.venue,link,link.id);
  } catch(e) { next(e); }
});
guestRouter.use('/:id', requireAuth, requirePermission('tickets.view'), requirePermission('tickets.export'), async (req,res,next) => {
  try {
    await loadOwnedVenue(req.params.id, actorOf(req));
    next();
  } catch(e) {
    if (e instanceof AppError) return failApp(res,e);
    next(e);
  }
});
guestRouter.get('/:id', async (req,res,next) => {
  try {
    const data = await prisma.guestLink.findMany({ where: { venueId: req.params.id }, select, orderBy: { createdAt: 'desc' } });
    res.json({ success: true, data });
  } catch(e) { next(e); }
});
guestRouter.post('/:id/file', async (req,res,next) => {
  try {
    const config = options.safeParse(req.body);
    if (!config.success) return error(res,'Проверьте формат');
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: req.params.id } });
    await download(req,res,venue,config.data);
  } catch(e) { next(e); }
});
guestRouter.post('/:id', async (req,res,next) => {
  try {
    const parsed = issue.safeParse(req.body);
    if (!parsed.success) return error(res,'Проверьте настройки ссылки');
    const venueId = req.params.id;
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: venueId } });
    if (!venue.date || venue.cancelled) return error(res,'Нет даты или мероприятие отменено');
    const deadline = passExpiry(venue.date);
    const { expiresAt: requested, ...config } = parsed.data;
    const expiresAt = requested ? new Date(Math.min(Date.parse(requested), +deadline)) : deadline;
    if (expiresAt <= new Date()) return error(res,'Срок уже истёк');
    const secret = createPassSecret();
    const link = await prisma.guestLink.create({ data: { ...config, venueId, expiresAt, tokenHash: hashPassSecret(secret) }, select });
    await recordAudit({ actor: actorOf(req), action: AuditActions.ISSUE, req, resource: 'venue', resourceId: venueId, metadata: { linkId: link.id } });
    res.set('Cache-Control','no-store').json({ success: true, data: { link, secret } });
  } catch(e) { next(e); }
});
guestRouter.delete('/:id/:linkId', async (req,res,next) => {
  try {
    const { id: venueId, linkId } = req.params;
    const data = await prisma.guestLink.updateMany({ where: { id: linkId, venueId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (data.count) await recordAudit({ actor: actorOf(req), action: AuditActions.REVOKE, req, resource: 'venue', resourceId: venueId, metadata: { linkId } });
    res.json({ success: true, data });
  } catch(e) { next(e); }
});
