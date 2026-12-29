import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { registerTicket, resetDatabase, seedSuperAdmin, seedVenueWithZone } from './helpers';
import { expireStaleBookings } from '../src/services/booking-expiry';
import { ErrorCodes } from '../src/errors';
import { syncTableSeats } from '../src/services/tableSeats';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];
let adminToken: string;

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'pipe',
  });
  process.env.ADMIN_PASSWORD_HASH = 'unused-in-tests';
  app = createApp({ prisma }).app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
  adminToken = (await seedSuperAdmin(prisma)).token;
});

function expectError(res: { status: number; body: { error?: { code?: string } } }, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.body.error?.code).toBe(code);
}

async function seedSeatedZone(seatCount = 4) {
  const { venueId, zoneId } = await seedVenueWithZone(prisma);
  await prisma.zone.update({ where: { id: zoneId }, data: { type: 'SEATED', capacity: seatCount } });
  const seats = [];
  for (let i = 0; i < seatCount; i++) {
    seats.push(await prisma.seat.create({
      data: { zoneId, number: i + 1, row: 0, sectionIndex: 0, posInSection: i },
    }));
  }
  return { venueId, zoneId, seats };
}

async function seedTableZone(chairs = 8) {
  const { venueId, zoneId } = await seedVenueWithZone(prisma);
  await prisma.zone.update({
    where: { id: zoneId },
    data: { type: 'TABLE', capacity: chairs, tableChairs: chairs, tableShape: 'ROUND' },
  });
  const table = await prisma.zoneTable.create({
    data: { zoneId, number: 1, shape: 'ROUND', chairCount: chairs, row: 0, col: 0, rows: 4, cols: 4 },
  });
  await syncTableSeats(prisma, table);
  const seats = await prisma.seat.findMany({
    where: { tableId: table.id },
    orderBy: { posInSection: 'asc' },
  });
  return { venueId, zoneId, table, seats };
}

describe('Ticket registration', () => {
  it('redeems a paid certificate once, atomically with the exact number of seats', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone();
    const buyer = { name: 'Test', phone: '+994504567890', email: 'test@example.com' };
    const gift = await prisma.giftOrder.create({ data: {
      ...buyer, id: crypto.randomUUID(), title: 'For two', quantity: 2, price: 40, optionId: 'test',
      issuedAt: new Date(), until: new Date(Date.now() + 86400000),
    } });
    const route = '/api/tickets/gift/' + gift.id + '/register';
    const send = (ids: string[]) => request(app).post(route).set('Authorization', 'Bearer ' + adminToken)
      .send({ ...buyer, venueId, items: [{ zoneId, seatIds: ids }] });
    await request(app).post(route).send({}).expect(401);
    await send([seats[0].id]).expect(409);
    await send([seats[0].id, 'missing']).expect(404);
    expect((await prisma.giftOrder.findUniqueOrThrow({ where: { id: gift.id } })).redeemedAt).toBeNull();
    const result = await send(seats.slice(0, 2).map(s => s.id)).expect(201);
    expect(result.body.data).toMatchObject({ status: 'CONFIRMED', totalPrice: 0 });
    await send(seats.slice(2).map(s => s.id)).expect(409);
    expect(await prisma.ticket.count({ where: { venueId, status: 'CONFIRMED', price: 0 } })).toBe(2);
    await prisma.giftOrder.delete({ where: { id: gift.id } });
  });

  it('creates a single ticket without a groupId', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: ticketId } });
    expect(ticket.groupId).toBeNull();
    const res = await request(app).get(`/api/tickets/${ticketId}`).expect(200);
    expect(res.body.data.ticket.id).toBe(ticketId);
    expect(res.body.data.ticket).not.toHaveProperty('phone');
    expect(res.body.data.ticket).not.toHaveProperty('email');
  });

  // The public ticket page showed the buyer, zone and seat but never named the event,
  // and so had nothing to link back to. Both public routes now carry it.
  it('returns the event a ticket belongs to, on the ticket and the group route', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const venue = await prisma.venue.findUniqueOrThrow({ where: { id: venueId } });
    const { ticketId } = await registerTicket(app, venueId, zoneId);

    const byId = await request(app).get(`/api/tickets/${ticketId}`).expect(200);
    expect(byId.body.data.event).toEqual({
      name: venue.name,
      slug: venue.slug,
      date: venue.date.toISOString(),
    });

    const group = await request(app).post('/api/tickets/register').send({
      name: 'Buyer',
      phone: '+994501234567',
      email: 'buyer@example.com',
      venueId,
      items: [{ zoneId, quantity: 2 }],
    }).expect(201);
    const groupId = group.body.data.groupId ?? group.body.data.id;
    const byGroup = await request(app).get(`/api/tickets/group/${groupId}`).expect(200);
    expect(byGroup.body.data.event.slug).toBe(venue.slug);
  });

  it('creates a group of 4 with a standalone groupId', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 4 }],
      })
      .expect(201);

    expect(res.body.data.groupId).toBeTruthy();
    const members = await prisma.ticket.findMany({ where: { groupId: res.body.data.groupId }, orderBy: { createdAt: 'asc' } });
    expect(members).toHaveLength(4);
    expect(members.every(m => m.groupId === res.body.data.groupId)).toBe(true);
    expect(members.every(m => m.id !== res.body.data.groupId)).toBe(true);
  });

  it('protects every group ticket from deletion', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const created = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 4 }],
      })
      .expect(201);

    const groupId = created.body.data.groupId as string;
    const members = await prisma.ticket.findMany({ where: { groupId }, orderBy: { createdAt: 'asc' } });
    expect(members).toHaveLength(4);

    for (const member of members) {
      await request(app).delete(`/api/tickets/${member.id}`).set('Authorization', `Bearer ${adminToken}`).expect(404);
    }
    expect(await prisma.ticket.count({ where: { groupId } })).toBe(4);
    await request(app).get(`/api/tickets/${groupId}`).expect(200);
  });

  it('sells a five-seat table only as 2 + 3 and generates revocable guest reports', async () => {
    const { venueId, zoneId, seats, table } = await seedTableZone(5);
    const auth = { Authorization: 'Bearer ' + adminToken };
    const layout = { rows: 4, cols: 4, cells: Array.from({ length: 4 }, () => Array(4).fill(zoneId)),
      furniture: [{ row:0, col:0, rows:4, cols:4, slots:[0,2,4,7,9], shape:'ROUND', turn:0, groups:[1,1,2,2,2] }] };
    await request(app).put('/api/venues/' + venueId + '/grid-layout').set(auth).send(layout).expect(200);
    const buy = (indexes: number[]) => request(app).post('/api/tickets/register').send({
      name:'Buyer', phone:'+994501234567', email:'buyer@example.com', venueId,
      items:[indexes.length ? {zoneId, seatIds:indexes.map(i => seats[i].id)} : {zoneId, tableId:table.id, quantity:1}],
    });
    await buy([0]).expect(409);
    await buy([0,2]).expect(409);
    await buy([]).expect(409);
    await buy([0,1]).expect(201);
    layout.furniture[0].groups = [1,2,2,2,2];
    await request(app).put('/api/venues/' + venueId + '/grid-layout').set(auth).send(layout).expect(409);
    const path = '/api/guests/' + venueId;
    const issued = await request(app).post(path).set(auth).send({format:'xlsx', bookings:true, label:'Зал / VIP'}).expect(200);
    const { link, secret } = issued.body.data;
    const download = () => request(app).post('/api/guests/download').send({token:secret});
    const report = async () => {
      const file = await download().buffer(true).parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      }).expect(200);
      const book = new (await import('exceljs')).Workbook();
      const name = decodeURIComponent(file.headers['content-disposition'].split("filename*=UTF-8''")[1]);
      expect(name).toMatch(/^Зал VIP_\d{2}\.\d{2}\.\d{4}_\d{2}-\d{2}-\d{2}\.xlsx$/);
      await book.xlsx.load(file.body);
      return book.worksheets[0];
    };
    const first = await report();
    expect(first.getCell('A3').value).toBe('Buyer');
    expect(first.getCell('B3').value).toBe('+994501234567');
    expect(first.getCell('F3').value).toBe(2);
    await buy([2,3,4]).expect(201);
    const combined = await report();
    expect(combined.getCell('F3').value).toBe(5);
    expect(combined.getCell('E3').value).toBe('1, 2, 3, 4, 5');
    expect(combined.getCell('A4').value).toBe('Всего мест — 5 · Столов — 1');
    await request(app).post(path + '/file').set(auth).send({format:'pdf',bookings:true}).expect(200).expect('Content-Type',/pdf/);
    await request(app).delete(path + '/' + link.id).set(auth).expect(200);
    await download().expect(400);
    await request(app).post('/api/venues/' + venueId + '/cancel').set(auth).expect(200);
    const copy = await request(app).post('/api/venues/' + venueId + '/duplicate').set(auth).expect(201);
    expect(copy.body.data.active).toBe(false);
    expect(copy.body.data.date).toBeNull();
    expect(copy.body.data.gridLayout.furniture[0].groups).toEqual([1,1,2,2,2]);
    const newZoneId = copy.body.data.gridLayout.cells[0][0];
    expect(newZoneId).not.toBe(zoneId);
    expect(await prisma.seat.count({where:{zoneId:newZoneId}})).toBe(5);
    expect(await prisma.ticket.count({where:{venueId:copy.body.data.id}})).toBe(0);
  });

  it('lists the main buyer once across tables and keeps different buyers separate', async () => {
    const { venueId, zoneId, table, seats } = await seedTableZone(4);
    const other = await prisma.zoneTable.create({
      data: { zoneId, number: 2, shape: 'ROUND', chairCount: 4 },
    });
    await syncTableSeats(prisma, other);
    const chair = await prisma.seat.findFirstOrThrow({where:{tableId:other.id,posInSection:0}});
    const base = {venueId, zoneId, zoneName:'VIP', phone:'+994501234567', price:25, status:'CONFIRMED' as const};
    await prisma.ticket.createMany({data:[
      {...base, groupId:'a', name:'Guest One', buyerName:'Buyer', tableId:other.id, seatId:chair.id},
      {...base, groupId:'a', name:'Buyer', buyerName:'Buyer', tableId:table.id, seatId:seats[1].id},
      {...base, groupId:'a', name:'Guest Two', buyerName:'Buyer', tableId:table.id, seatId:seats[0].id},
      {...base, name:'Buyer', phone:'+994501234568', tableId:table.id, seatId:seats[2].id},
      {...base, name:'Other', tableId:table.id, seatId:seats[3].id},
    ]});
    const { guestReport } = await import('../src/services/guest-report');
    const venue = await prisma.venue.findUniqueOrThrow({where:{id:venueId}});
    const book = new (await import('exceljs')).Workbook();
    await book.xlsx.load(await guestReport(venue,false,'xlsx'));
    const sheet = book.worksheets[0];
    expect(sheet.rowCount).toBe(7);
    const row = sheet.getRows(3,4)!.find(r => r.getCell(6).value === 2)!;
    expect([1,2,3,4,5,6,7].map(i => row.getCell(i).value)).toEqual(['Buyer', base.phone, 'VIP', 1, '1, 2', 2, 'Подтверждён']);
    expect([1,2,3,4,5,6,7].map(i => sheet.getRow(row.number + 1).getCell(i).value)).toEqual(['', '', 'VIP', 2, '1', 1, 'Подтверждён']);
    expect(sheet.getCell('A7').value).toBe('Всего мест — 5 · Столов — 2');
  });

  it('copies contacts and closes links and sales two hours after start', async () => {
    const auth = { Authorization: 'Bearer ' + adminToken };
    const content = { name:'Club', address:'Baku', phone:'123', whatsapp:'', instagram:'', website:'https://example.com', map:'', ru:'Зал', az:'', en:'' };
    const saved = await request(app).post('/api/contact-templates').set(auth).send({name:'Club',content}).expect(200);
    const {venueId,zoneId} = await seedVenueWithZone(prisma);
    const url = '/api/venues/' + venueId;
    const date = new Date(Date.now() - 3600000);
    await request(app).patch(url).set(auth).send({contacts:saved.body.data.content,date:date.toISOString()}).expect(200);
    await request(app).delete('/api/contact-templates/' + saved.body.data.id).set(auth).expect(200);
    expect((await prisma.venue.findUniqueOrThrow({where:{id:venueId}})).contacts).toEqual(content);
    const pass = await request(app).post(url + '/checkin-passes').set(auth).send({}).expect(201);
    const issued = await request(app).post('/api/guests/' + venueId).set(auth).send({format:'pdf', bookings:false, label:'Staff'}).expect(200);
    expect(issued.body.data.link.expiresAt).toBe(new Date(+date + 7200000).toISOString());
    expect(pass.body.data.pass.expiresAt).toBe(issued.body.data.link.expiresAt);
    const { findValidPass } = await import('../src/services/checkin-pass');
    expect(await findValidPass(pass.body.data.secret)).toBeTruthy();
    await prisma.venue.update({where:{id:venueId},data:{date:new Date(Date.now()-7200000)}});
    expect(await findValidPass(pass.body.data.secret)).toBeNull();
    await request(app).post('/api/guests/download').send({token:issued.body.data.secret}).expect(400);
    await request(app).post('/api/tickets/register').send({name:'Buyer',phone:'+994501234567',email:'buyer@example.com',venueId,items:[{zoneId,quantity:1}]}).expect(409);
    await request(app).patch(url).set(auth).send({active:true}).expect(409);
  });

  it('rejects quantity 100000000 with 4xx before allocating a huge array', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 100000000 }],
      });
    expectError(res, 400, ErrorCodes.INVALID_QUANTITY);
  });

  it('rejects purchase for an inactive venue', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.venue.update({ where: { id: venueId }, data: { active: false } });
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 1 }],
      });
    expectError(res, 409, ErrorCodes.EVENT_NOT_AVAILABLE);
  });

  it('rejects purchase for a past venue', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    await prisma.venue.update({ where: { id: venueId }, data: { date: new Date('2020-01-01T00:00:00Z') } });
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 1 }],
      });
    expectError(res, 409, ErrorCodes.EVENT_NOT_AVAILABLE);
  });

  it('rejects an occupied seated seat with SEAT_ALREADY_BOOKED', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone(2);
    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Second',
        phone: '+994501234568',
        email: 'b@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      });
    expectError(res, 409, ErrorCodes.SEAT_ALREADY_BOOKED);
  });

  it('allows rebooking a seat after the previous booking expires', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone(2);
    const created = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    await prisma.ticket.update({
      where: { id: created.body.data.id },
      data: { expiresAt: new Date('2020-01-01T00:00:00Z') },
    });
    await expireStaleBookings(prisma);

    const expired = await prisma.ticket.findUniqueOrThrow({ where: { id: created.body.data.id } });
    expect(expired.status).toBe('EXPIRED');
    expect(expired.seatId).toBe(seats[0].id);

    const listed = await request(app).get(`/api/zones/${zoneId}/seats`).expect(200);
    const listedSeat = listed.body.data.find((s: { id: string }) => s.id === seats[0].id);
    expect(listedSeat.occupied).toBe(false);

    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Second',
        phone: '+994501234568',
        email: 'b@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    const live = await prisma.ticket.findMany({
      where: { seatId: seats[0].id, status: { in: ['BOOKED', 'PENDING', 'CONFIRMED'] } },
    });
    expect(live).toHaveLength(1);
  });

  it('allows rebooking a seat after the previous booking is rejected', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone(2);
    const created = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    await request(app)
      .patch(`/api/tickets/${created.body.data.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'REJECTED' })
      .expect(200);

    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Second',
        phone: '+994501234568',
        email: 'b@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);
  });

  it('rejects table overbooking with TABLE_CAPACITY_EXCEEDED', async () => {
    const { venueId, zoneId, table } = await seedTableZone(2);
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, tableId: table.id, quantity: 3 }],
      });
    expectError(res, 409, ErrorCodes.TABLE_CAPACITY_EXCEEDED);
  });

  it('books a single table chair without taking the rest of the table', async () => {
    const { venueId, zoneId, table, seats } = await seedTableZone(4);
    const first = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[1].id] }],
      })
      .expect(201);

    const ticket = await prisma.ticket.findUniqueOrThrow({ where: { id: first.body.data.id } });
    expect(ticket.seatId).toBe(seats[1].id);
    expect(ticket.tableId).toBe(table.id);

    const listed = await request(app).get(`/api/zones/${zoneId}/tables`).expect(200);
    const listedTable = listed.body.data.find((t: { id: string }) => t.id === table.id);
    expect(listedTable.available).toBe(3);
    const occupied = listedTable.seats.filter((s: { occupied: boolean }) => s.occupied);
    expect(occupied).toHaveLength(1);
    expect(occupied[0].id).toBe(seats[1].id);

    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Other',
        phone: '+994501234568',
        email: 'other@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[2].id] }],
      })
      .expect(201);
  });

  it('books two chairs at the same table as separate seats', async () => {
    const { venueId, zoneId, seats } = await seedTableZone(4);
    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id, seats[2].id] }],
      })
      .expect(201);

    expect(res.body.data.groupId).toBeTruthy();
    const members = await prisma.ticket.findMany({ where: { groupId: res.body.data.groupId } });
    expect(members).toHaveLength(2);
    expect(new Set(members.map(m => m.seatId))).toEqual(new Set([seats[0].id, seats[2].id]));
  });

  it('rejects a duplicate purchase of the same table chair', async () => {
    const { venueId, zoneId, seats } = await seedTableZone(4);
    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    const res = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Second',
        phone: '+994501234568',
        email: 'b@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      });
    expectError(res, 409, ErrorCodes.SEAT_ALREADY_BOOKED);
  });
});

describe('PATCH /api/tickets/:id/status', () => {
  it('rejects confirming an expired ticket whose seat was resold', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone(2);
    const first = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    await prisma.ticket.update({
      where: { id: first.body.data.id },
      data: { expiresAt: new Date('2020-01-01T00:00:00Z') },
    });
    await expireStaleBookings(prisma);

    await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Second',
        phone: '+994501234568',
        email: 'b@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    const res = await request(app)
      .patch(`/api/tickets/${first.body.data.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONFIRMED' });

    expectError(res, 409, ErrorCodes.SEAT_ALREADY_BOOKED);

    const stale = await prisma.ticket.findUniqueOrThrow({ where: { id: first.body.data.id } });
    expect(stale.status).toBe('EXPIRED');
    const live = await prisma.ticket.findMany({
      where: { seatId: seats[0].id, status: { in: ['BOOKED', 'PENDING', 'CONFIRMED'] } },
    });
    expect(live).toHaveLength(1);
  });

  it('confirms an expired ticket when its seat is still free', async () => {
    const { venueId, zoneId, seats } = await seedSeatedZone(2);
    const created = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'First',
        phone: '+994501234567',
        email: 'a@example.com',
        venueId,
        items: [{ zoneId, seatIds: [seats[0].id] }],
      })
      .expect(201);

    await prisma.ticket.update({
      where: { id: created.body.data.id },
      data: { expiresAt: new Date('2020-01-01T00:00:00Z') },
    });
    await expireStaleBookings(prisma);

    await request(app)
      .patch(`/api/tickets/${created.body.data.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'CONFIRMED' })
      .expect(200);

    const confirmed = await prisma.ticket.findUniqueOrThrow({ where: { id: created.body.data.id } });
    expect(confirmed.status).toBe('CONFIRMED');
  });
});

describe('Check-in', () => {
  it('checks in a confirmed ticket and rejects a double check-in', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    await prisma.ticket.update({ where: { id: ticketId }, data: { status: 'CONFIRMED' } });

    await request(app)
      .post(`/api/tickets/${ticketId}/checkin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);

    const again = await request(app)
      .post(`/api/tickets/${ticketId}/checkin`)
      .set('Authorization', `Bearer ${adminToken}`);
    expectError(again, 409, ErrorCodes.TICKET_ALREADY_CHECKED_IN);
  });

  it('rejects check-in of a booked ticket', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const { ticketId } = await registerTicket(app, venueId, zoneId);
    const res = await request(app)
      .post(`/api/tickets/${ticketId}/checkin`)
      .set('Authorization', `Bearer ${adminToken}`);
    expectError(res, 409, ErrorCodes.TICKET_NOT_CONFIRMED);
  });

  it('checks in a group by person ids', async () => {
    const { venueId, zoneId } = await seedVenueWithZone(prisma);
    const created = await request(app)
      .post('/api/tickets/register')
      .send({
        name: 'Buyer',
        phone: '+994501234567',
        email: 'buyer@example.com',
        venueId,
        items: [{ zoneId, quantity: 2 }],
      })
      .expect(201);
    const groupId = created.body.data.groupId as string;
    await prisma.ticket.updateMany({ where: { groupId }, data: { status: 'CONFIRMED' } });
    const members = await prisma.ticket.findMany({ where: { groupId } });

    await request(app)
      .post(`/api/tickets/group/${groupId}/checkin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ personIds: members.map(m => m.id) })
      .expect(200);

    const after = await prisma.ticket.findMany({ where: { groupId } });
    expect(after.every(t => t.checkedIn)).toBe(true);

    const again = await request(app)
      .post(`/api/tickets/group/${groupId}/checkin`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ personIds: members.map(m => m.id) });
    expectError(again, 409, ErrorCodes.TICKET_ALREADY_CHECKED_IN);
  });
});

describe('GET /api/venues?all=true', () => {
  it('requires auth', async () => {
    const res = await request(app).get('/api/venues?all=true');
    expect(res.status).toBe(401);
  });
});
