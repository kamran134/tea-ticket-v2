import { Router } from 'express';
import { z } from 'zod';
import { actorOf, requireAuth } from '../middleware/auth';
import { can } from '../services/permissions';
import { prisma } from '../db';

const url = z.union([z.literal(''), z.string().max(500).url().regex(/^https?:\/\//i)]);
export const contactSchema = z.object({
  name: z.string().trim().min(1).max(150),
  address: z.string().max(300),
  phone: z.string().max(40),
  whatsapp: z.string().max(40),
  instagram: url, website: url, map: url,
  ru: z.string().max(1000), az: z.string().max(1000), en: z.string().max(1000),
});
const input = z.object({ name: z.string().trim().min(1).max(100), content: contactSchema });
export const contactsRouter = Router();
contactsRouter.use(requireAuth, (req, res, next) => {
  const actor = actorOf(req);
  if (can(actor, 'events.edit') || can(actor, 'events.create')) return next();
  res.sendStatus(403);
});
contactsRouter.get('/', async (req, res, next) => {
  try {
    const data = await prisma.contactTemplate.findMany({ where: { ownerId: actorOf(req).id }, orderBy: { name: 'asc' } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
});
contactsRouter.post('/:id?', async (req, res, next) => {
  const parsed = input.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ success: false, error: 'Проверьте название и ссылки (https://)' });
  try {
    const ownerId = actorOf(req).id;
    const data = req.params.id
      ? await prisma.contactTemplate.update({ where: { id: req.params.id, ownerId }, data: parsed.data })
      : await prisma.contactTemplate.create({ data: { ...parsed.data, ownerId } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
});
contactsRouter.delete('/:id', async (req, res, next) => {
  try {
    const data = await prisma.contactTemplate.deleteMany({ where: { id: req.params.id, ownerId: actorOf(req).id } });
    res.json({ success: true, data });
  } catch (e) { next(e); }
});
