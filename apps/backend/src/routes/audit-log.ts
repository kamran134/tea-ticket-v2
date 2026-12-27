import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db';
import { ErrorCodes, fail, failZod } from '../errors';
import { explainResult, logQuery, logSql, type LogRow } from '../services/admin-logs';
import { buyerInfo, buyerSql, type OrderInfo } from '../services/log-buyers';
import { actorOf, requireAuth, requirePermission } from '../middleware/auth';

export const auditLogRouter = Router();

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  action: z.string().max(100).optional(),
  actorId: z.string().max(50).optional(),
});

auditLogRouter.get('/', requireAuth, requirePermission('audit.view'), async (req, res) => {
  const parsed = querySchema.safeParse(req.query);
  if (!parsed.success) return failZod(res, parsed.error);

  const { limit, offset, action, actorId } = parsed.data;
  const where = {
    ...(action && { action }),
    ...(actorId && { actorId }),
  };

  try {
    const [entries, total] = await Promise.all([
      prisma.adminAuditLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: offset,
        take: limit,
      }),
      prisma.adminAuditLog.count({ where }),
    ]);
    return res.json({ success: true, data: { entries, total, limit, offset } });
  } catch {
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Failed to fetch audit log');
  }
});

auditLogRouter.post('/events', requireAuth, async (req, res) => {
  if (!actorOf(req).isSuperAdmin) return fail(res, 403, ErrorCodes.FORBIDDEN, 'Нет доступа');
  const parsed = logQuery.safeParse(req.body);
  if (!parsed.success) return failZod(res, parsed.error);
  try {
    const rows = await prisma.$queryRaw<LogRow[]>(logSql(parsed.data));
    const { limit } = parsed.data;
    const page = rows.slice(0, limit);
    const ids = [...new Set(page.flatMap(row => row.checkout ? [row.checkout] : []))];
    const orders = ids.length ? await prisma.$queryRaw<OrderInfo[]>(buyerSql(ids)) : [];
    const buyers = new Map(orders.filter(order => ids.includes(order.cid))
      .map(order => [order.cid, buyerInfo(order, orders)]));
    const entries = page.map(row => ({
      ...explainResult(row), buyer: row.checkout ? buyers.get(row.checkout) ?? null : null,
    }));
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, data: { entries, more: rows.length > limit } });
  } catch (err) {
    console.error('[admin-logs]', err);
    return fail(res, 500, ErrorCodes.INTERNAL_ERROR, 'Не удалось загрузить логи');
  }
});
