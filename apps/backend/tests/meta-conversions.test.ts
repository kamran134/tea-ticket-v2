import { execSync } from 'child_process';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import {
  createMetaConversions,
  loadMetaConversionsConfig,
  MetaConversionError,
  type MetaPurchaseEvent,
} from '../src/services/meta';
import { createMetaEventSender } from '../src/services/meta/conversions-api';
import { PaymentService, getBookingHoldMs } from '../src/services/payments/payment-service';
import { FakeSyncProvider, providerState, registerTicket, resetDatabase, seedVenueWithZone } from './helpers';

const prisma = new PrismaClient();
const send = vi.fn<(event: MetaPurchaseEvent) => Promise<void>>();
const config = {
  pixelId: '123',
  accessToken: 'secret-token',
  apiVersion: 'v26.0',
  testEventCode: null,
  publicFrontendUrl: 'https://tickets.example',
};
const meta = createMetaConversions(prisma, config, send);
const FBP = 'fb.1.1700000000000.123456';
const FBC = 'fb.1.1700000000000.IwAR_click-id';

let provider: FakeSyncProvider;
let paymentService: PaymentService;
let app: ReturnType<typeof createApp>['app'];

beforeAll(() => {
  execSync('npx prisma migrate deploy', { cwd: process.cwd(), env: process.env, stdio: 'pipe' });
});

beforeEach(async () => {
  await resetDatabase(prisma);
  send.mockReset().mockResolvedValue(undefined);
  provider = new FakeSyncProvider();
  paymentService = new PaymentService({
    prisma,
    provider,
    publicAppUrl: 'http://localhost:3001',
    webhookBaseUrl: 'http://localhost:3001',
    bookingHoldMs: getBookingHoldMs(),
  });
  app = createApp({ prisma, paymentService, metaConversions: meta }).app;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

async function startPayment(attribution: unknown = { fbp: FBP, fbc: FBC }) {
  const { venueId, zoneId } = await seedVenueWithZone(prisma);
  const { ticketId } = await registerTicket(app, venueId, zoneId);
  const res = await request(app)
    .post('/api/payments')
    .set('User-Agent', 'Test Browser')
    .send({ ticketId, attribution })
    .expect(201);
  return { ticketId, paymentId: res.body.data.paymentId as string };
}

/** The buyer never returns to the site: the cron notices the payment. */
async function payAtBank(): Promise<void> {
  provider.nextState = providerState({ amount: '25.0000', status: 'SUCCEEDED', paidAt: new Date().toISOString() });
  await paymentService.reconcilePendingPayments();
}

const conversionOf = (paymentId: string) => prisma.metaConversion.findUniqueOrThrow({ where: { paymentId } });
const makeDue = () => prisma.metaConversion.updateMany({ data: { nextAttemptAt: new Date(0) } });

describe('Meta purchase events', () => {
  it('reports a paid order once, without personal data or the ticket id', async () => {
    const { ticketId, paymentId } = await startPayment();
    await meta.processBatch();
    expect(send).not.toHaveBeenCalled();

    await payAtBank();
    await paymentService.reconcilePendingPayments();
    expect(await meta.processBatch()).toEqual({ sent: 1 });
    expect(await meta.processBatch()).toEqual({ sent: 0 });

    const venue = await prisma.venue.findFirstOrThrow();
    const event = send.mock.calls[0][0];
    expect(event).toMatchObject({
      event_name: 'Purchase',
      event_id: paymentId,
      action_source: 'website',
      event_source_url: `https://tickets.example/e/${venue.slug}`,
      user_data: { fbp: FBP, fbc: FBC, client_user_agent: 'Test Browser' },
      custom_data: { currency: 'USD', value: 14.71, content_ids: [venue.slug], num_items: 1 },
    });
    expect(Math.abs(event.event_time - Date.now() / 1000)).toBeLessThan(60);
    const json = JSON.stringify(event);
    for (const secret of [ticketId, 'Test Buyer', '994501234567', 'buyer@example.com']) {
      expect(json).not.toContain(secret);
    }

    expect(await conversionOf(paymentId)).toMatchObject({
      status: 'SENT', fbp: null, fbc: null, clientIp: null, clientUserAgent: null,
    });
  });

  it('ignores malformed cookies and still opens the payment', async () => {
    const { paymentId } = await startPayment({ fbp: '<script>', fbc: 42 });
    expect(await conversionOf(paymentId)).toMatchObject({ fbp: null, fbc: null });
    expect((await startPayment('nonsense')).paymentId).toBeTruthy();
  });

  it('stores and reports nothing without the buyer\'s consent', async () => {
    await startPayment(null);
    await payAtBank();
    await meta.processBatch();
    expect(await prisma.metaConversion.count()).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('stores nothing when the Conversions API is not configured', async () => {
    app = createApp({ prisma, paymentService }).app;
    await startPayment();
    expect(await prisma.metaConversion.count()).toBe(0);
    await payAtBank();
    expect((await prisma.ticket.findFirstOrThrow()).status).toBe('CONFIRMED');
  });

  it('does not report a payment that needs review', async () => {
    const { paymentId } = await startPayment();
    provider.nextState = providerState({ amount: '1.0000', status: 'SUCCEEDED', paidAt: new Date().toISOString() });
    await paymentService.reconcilePendingPayments();
    await meta.processBatch();
    expect(send).not.toHaveBeenCalled();
    expect((await conversionOf(paymentId)).status).toBe('WAITING');
  });

  it('does not report free or manually confirmed orders', async () => {
    const { ticketId } = await startPayment();
    await prisma.ticket.update({
      where: { id: ticketId },
      data: { status: 'CONFIRMED', confirmationSource: 'MANUAL' },
    });
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.zone.update({ where: { id: zoneId }, data: { price: 0 } });
    await registerTicket(app, venueId, zoneId);
    await meta.processBatch();
    expect(send).not.toHaveBeenCalled();
  });

  it('retries a temporary failure and leaves the ticket confirmed', async () => {
    const { ticketId, paymentId } = await startPayment();
    await payAtBank();
    send.mockRejectedValueOnce(new MetaConversionError('NETWORK', false));
    await meta.processBatch();
    expect(await conversionOf(paymentId)).toMatchObject({ status: 'PENDING', attempts: 1, lastError: 'NETWORK', fbp: FBP });
    expect((await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } })).status).toBe('CONFIRMED');

    expect(await meta.processBatch()).toEqual({ sent: 0 });
    await makeDue();
    expect(await meta.processBatch()).toEqual({ sent: 1 });
  });

  it('gives up on a permanent refusal and clears the identifiers', async () => {
    const { paymentId } = await startPayment();
    await payAtBank();
    send.mockRejectedValueOnce(new MetaConversionError('HTTP_400_CODE_190', true));
    await meta.processBatch();
    await makeDue();
    await meta.processBatch();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await conversionOf(paymentId)).toMatchObject({ status: 'FAILED', fbp: null, clientIp: null });
  });

  it('deletes the identifiers of payments never made', async () => {
    await startPayment();
    await prisma.metaConversion.updateMany({ data: { createdAt: new Date(Date.now() - 25 * 60 * 60_000) } });
    await meta.processBatch();
    expect(await prisma.metaConversion.count()).toBe(0);
  });
});

describe('Conversions API client', () => {
  const event = { event_name: 'Purchase' } as MetaPurchaseEvent;
  const answer = (status: number, error: unknown) =>
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error }), { status })));

  it('keeps the token out of the URL', async () => {
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetchMock);
    await createMetaEventSender({ ...config, testEventCode: 'TEST1' })(event);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v26.0/123/events');
    expect(JSON.parse(String(init.body))).toEqual({
      data: [event], access_token: 'secret-token', test_event_code: 'TEST1',
    });
  });

  it.each([
    [400, { code: 100, message: 'Malformed access token secret-token' }, true],
    [400, { code: 4 }, false],
    [429, {}, false],
    [503, {}, false],
  ])('classifies HTTP %i %j', async (status, error, permanent) => {
    answer(status, error);
    const failure = await createMetaEventSender(config)(event).catch((err: unknown) => err);
    expect(failure).toMatchObject({ permanent });
    expect(String(failure)).not.toContain('secret-token');
  });

  it('is off until both the id and the token are set', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(loadMetaConversionsConfig({})).toBeNull();
    expect(loadMetaConversionsConfig({ META_PIXEL_ID: '123' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(loadMetaConversionsConfig({ META_PIXEL_ID: '123', META_CAPI_ACCESS_TOKEN: 't' })).toMatchObject({ pixelId: '123' });
  });
});
