import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { ticketsRouter } from './tickets';

const db = vi.hoisted(() => {
  const tx = {
    venue: { findUnique: () => ({ id:'v', active:true, date:null, currency:'₼', generalAdmission:false }) },
    zone: { findMany: vi.fn() },
    zoneTable: { findMany: () => [{ id:'table', zoneId:'z', chairCount:4 }] },
    ticket: { count: () => 0, create: vi.fn(() => ({ id:'ticket' })), createMany: vi.fn(), updateMany: vi.fn(() => ({ count: 0 })) },
    $queryRaw: vi.fn(),
  };
  return { ...tx, $transaction: (fn: (client: typeof tx) => unknown) => fn(tx) };
});
vi.mock('../db', () => ({ prisma: db }));
const app = express().use(express.json()).use(ticketsRouter);
const buyer = { name:'Anna', phone:'123456789', email:'anna@example.org', venueId:'v' };
const zone = { id:'z', price:20, capacity:5, name:'VIP', type:'GENERAL', depositMode:'PERSON', depositAmount:50, depositNote:'Menu' };
const items = [{ zoneId:'z', quantity:2 }];

it.each([undefined, { z: '["PERSON",40,"Menu"]' }, {z:'["PERSON",50,"Old"]'}])('rejects missing or stale terms %j', async deposits => {
  db.zone.findMany.mockReturnValue([zone]);
  await request(app).post('/register').send({ ...buyer, items, deposits }).expect(409);
});
it('refuses partial purchases of whole tables', async () => {
  db.zone.findMany.mockReturnValue([{...zone, type:'TABLE', depositMode:'WHOLE'}]);
  await request(app).post('/register').send({
    ...buyer, items:[{...items[0],tableId:'table'}], deposits:{z:'["WHOLE",50,"Menu"]'},
  }).expect(409);
});
it('snapshots accepted terms but excludes the deposit from payment', async () => {
  db.zone.findMany.mockReturnValue([zone]);
  const result = await request(app).post('/register').send({
    ...buyer, items, deposits:{z:'["PERSON",50,"Menu"]'},
  }).expect(201);
  expect(result.body.data.totalPrice).toBe(40);
  expect(db.ticket.create).toHaveBeenCalledWith({data:expect.objectContaining({
    depositAcceptedAt: expect.any(Date), depositInfo: expect.stringContaining('50 ₼ на человека Menu'),
  })});
});
