import { z } from 'zod';

export const furnitureSchema = z.object({
  row: z.number().int().min(0).max(99),
  col: z.number().int().min(0).max(99),
  rows: z.number().int().min(1).max(100).optional(),
  cols: z.number().int().min(1).max(100).optional(),
  shape: z.enum(['ROUND', 'RECT', 'SOFA', 'SQUARE']),
  turn: z.number().int().min(0).max(3),
  // Array order is the seat number, value is the physical slot.
  // One group identifier per chair, in chair-number order.
  groups: z.array(z.number().int().min(1).max(12)).max(12).optional(),
  slots: z.array(z.number().int().min(0).max(11)).min(1).max(12),
}).refine(t => (!t.groups || t.groups.length === t.slots.length) && (t.rows == null) === (t.cols == null) && new Set(t.slots).size === t.slots.length &&
  (t.shape !== 'SQUARE' || t.slots.every(i => i < 4)) &&
  (t.shape !== 'SOFA' || t.slots.every(i => i < 8)), 'Недопустимая расстановка мест');

export type Furniture = z.infer<typeof furnitureSchema>;
