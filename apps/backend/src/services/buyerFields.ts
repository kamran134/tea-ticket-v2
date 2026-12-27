import { z } from 'zod';

export const buyerFields = {
  name: z.string().trim().min(1).max(200),
  phone: z.string().trim().min(7).max(20).regex(/^\+?[0-9 ()-]+$/).refine(v => v.replace(/\D/g, '').length >= 7),
  email: z.string().trim().email().max(200),
};
