import { PrismaClient } from '@prisma/client';
import { notifyDashboard } from './services/dashboard-updates';

// A single shared connection pool for the whole process — each route file
// used to construct its own PrismaClient, opening its own pool (~9 idle
// connections each by default) for no reason.
export const prisma = new PrismaClient();
prisma.$use(notifyDashboard);
