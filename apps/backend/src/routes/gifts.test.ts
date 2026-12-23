import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import type { PaymentService } from '../services/payments/payment-service';
import { giftRouter } from './gifts';

const db = vi.hoisted(() => ({
  giftSettings: { findUnique: vi.fn(() => ({ enabled:true })) },
  giftOption: { findMany: vi.fn(() => [{ id:'two', title:'Для двоих', price:'60', quantity:2, days:90, until:null }]) },
  giftOrder: { create: vi.fn(({data}) => data), findUnique: vi.fn() },
  payment: { findUnique: vi.fn() },
}));
vi.mock('../db', () => ({ prisma: db }));
const start = vi.fn(() => ({ payment:{ redirectUrl:'/mock' } }));
function storefront(ready = true) {
  const payments = { createGiftPayment:start } as unknown as PaymentService;
  return express().use(express.json()).use(giftRouter(payments, ready));
}
const buyer = { name:'Anna', phone:'12345678', email:'anna@example.org', lang:'ru', optionId:'two',
  quantity:2, days:90, until:null, price:'60' };

it('requires the buyer email and checks the displayed offer before charging', async () => {
  await request(storefront()).post('/buy').send({...buyer,email:''}).expect(400);
  await request(storefront()).post('/buy').send({...buyer,price:'1'}).expect(409);
  await request(storefront(false)).post('/buy').send(buyer).expect(409);
  db.giftSettings.findUnique.mockReturnValueOnce({enabled:false});
  await request(storefront()).post('/buy').send(buyer).expect(409);
  expect(start).not.toHaveBeenCalled();
  await request(storefront()).post('/buy').send(buyer).expect(200);
  expect(start).toHaveBeenCalledWith(expect.objectContaining({...buyer,id:expect.stringMatching(/^gift_/)}));
});
it('only downloads a paid, issued and unblocked gift with its return token', async () => {
  const app = storefront();
  const payment = { checkoutId:'gift_123', status:'SUCCEEDED' };
  const order = { ...buyer, issuedAt:new Date(), code:'GIFT-1111-2222-3333', until:new Date('2030-01-01') };
  await request(app).get('/pdf/unknown').expect(404);
  db.payment.findUnique.mockResolvedValueOnce({...payment,status:'CREATED'}).mockResolvedValue(payment);
  await request(app).get('/pdf/token').expect(404);
  db.giftOrder.findUnique.mockResolvedValueOnce({...order,blocked:true}).mockResolvedValue(order);
  await request(app).get('/pdf/token').expect(404);
  await request(app).get('/pdf/token').expect(200).expect('Content-Type', /application\/pdf/);
  expect(db.payment.findUnique).toHaveBeenCalledWith({where:{returnToken:'token'}});
});
