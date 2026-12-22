import { expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createEmailJobProcessor, loadEmailConfig, type TicketEmailSender } from './email';
import { PaymentService } from './payments/payment-service';
import type { PaymentProvider } from './payments/payment-provider';
import { giftPdf } from './gift-pdf';

it.each(['ru','en','az'])('creates the %s certificate only after issuance', async lang => {
  const order = { lang, code: null, until: new Date('2028-02-28'), quantity: 3 };
  await expect(giftPdf(order, 'test@example.org')).rejects.toThrow('Unissued');
  const pdf = await giftPdf({ ...order, code: 'GIFT-1111-2222-3333' }, 'test@example.org');
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.toString('latin1').match(/\/Type \/Page\b/g)).toHaveLength(1);
});

it('issues once on bank confirmation and emails the buyer a PDF without a ticket QR', async () => {
  const payment = { id: 'p1', checkoutId: 'gift_1', providerPaymentId: 'bank1', status: 'CREATED', amount: '19.0000' };
  const order = { email: 'buyer@example.org', quantity: 2, lang: 'ru', days: 60, issuedAt: null, until: null };
  const job = { id: 'j1', status: 'PENDING' };
  const insert = vi.fn(({ data }) => Object.assign(job, data));
  const store = {
    payment: {
      findMany: () => [{ ...payment }], findUnique: () => ({ ...payment }),
      update: ({ data }: {data: object}) => Object.assign(payment, data),
    },
    giftOrder: {
      findUniqueOrThrow: () => order,
      updateMany: ({ data }: {data: object}) => { Object.assign(order, data); return { count: 1 }; },
    },
    emailJob: {
      create: insert, findMany: () => job.status === 'PENDING' ? [job] : [], findUnique: () => job,
      updateMany: ({data}: {data: {status:string}}) => { job.status = data.status; return {count:1}; },
      update: ({data}: {data:object}) => Object.assign(job, data),
    },
    $transaction: (fn: (db: unknown) => unknown) => fn(store),
  };
  const prisma = store as unknown as PrismaClient;
  const provider = { getPaymentStatus: async () => ({ status:'SUCCEEDED', amount:'19.0000' }) } as unknown as PaymentProvider;
  const payments = new PaymentService({ prisma, provider, publicAppUrl:'', webhookBaseUrl:'', bookingHoldMs:1000 });
  await payments.reconcilePendingPayments();
  await payments.reconcilePendingPayments();
  expect(payment.status).toBe('SUCCEEDED');
  expect(insert).toHaveBeenCalledTimes(1);
  expect(job).toMatchObject({ recipient: order.email, type:'GIFT_CERTIFICATE' });
  expect(order).toMatchObject({ code: expect.stringMatching(/^GIFT-/), until: expect.any(Date) });
  const send = vi.fn<TicketEmailSender['send']>().mockResolvedValue({providerMessageId:'m1'});
  await createEmailJobProcessor(prisma, loadEmailConfig(), {send}).processBatch();
  expect(send).toHaveBeenCalledTimes(1);
  const mail = send.mock.calls[0][0];
  expect(mail.recipient).toBe(order.email);
  expect(mail.qrPng).toBeUndefined();
  expect(mail.text).toContain('Если для выбранных мест предусмотрен депозит');
  expect(mail.ticketPdf?.content.subarray(0,5).toString()).toBe('%PDF-');
  expect(job.status).toBe('ACCEPTED');
});
