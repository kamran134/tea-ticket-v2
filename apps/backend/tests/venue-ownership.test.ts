import { execSync } from 'child_process';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PrismaClient } from '@prisma/client';
import request from 'supertest';
import { createApp } from '../src/app';
import { ErrorCodes } from '../src/errors';
import {
  registerTicket,
  resetDatabase,
  seedAdminUser,
  seedSuperAdmin,
  seedSystemRoles,
  TEST_ADMIN_PASSWORD,
  futureEventDate,
} from './helpers';

const prisma = new PrismaClient();
let app: ReturnType<typeof createApp>['app'];

beforeAll(async () => {
  execSync('npx prisma migrate deploy', {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'pipe',
  });
  app = createApp({ prisma }).app;
});

beforeEach(async () => {
  await resetDatabase(prisma);
});

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

function expectError(res: { status: number; body: { error?: { code?: string } } }, status: number, code: string) {
  expect(res.status).toBe(status);
  expect(res.body.error?.code).toBe(code);
}

async function createVenue(token: string, name: string) {
  const res = await request(app)
    .post('/api/venues')
    .set(auth(token))
    .send({ name, date: futureEventDate().toISOString() })
    .expect(201);
  return res.body.data as { id: string; name: string; createdById: string };
}

describe('Venue ownership', () => {
  it('allows deleting drafts but never a published event that was hidden again', async () => {
    await seedSystemRoles(prisma);
    const admin = await seedSuperAdmin(prisma);
    const headers = auth(admin.token);
    const created = await request(app).post('/api/venues').set(headers)
      .send({ name: 'Draft', active: false, date: futureEventDate().toISOString() }).expect(201);
    expect(created.body.data.draft).toBe(true);
    const path = '/api/venues/' + created.body.data.id;
    for (const active of [true, false]) {
      const updated = await request(app).patch(path).set(headers).send({ active }).expect(200);
      expect(updated.body.data.draft).toBe(false);
      await request(app).delete(path + '/draft').set(headers).expect(409);
    }
    const copy = await request(app).post(path + '/duplicate').set(headers).expect(201);
    expect(copy.body.data.draft).toBe(true);
    await request(app).delete('/api/venues/' + copy.body.data.id + '/draft').set(headers).expect(200);
    expect(await prisma.venue.findUnique({ where: { id: copy.body.data.id } })).toBeNull();
  });

  it('lets a Manager see only their own events; Super Admin sees all', async () => {
    await seedSystemRoles(prisma);
    const managerA = await seedAdminUser(prisma, {
      email: 'a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
      name: 'Manager A',
    });
    const managerB = await seedAdminUser(prisma, {
      email: 'b@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
      name: 'Manager B',
    });
    const superAdmin = await seedSuperAdmin(prisma);

    const venueA = await createVenue(managerA.token, 'Event A');
    const venueB = await createVenue(managerB.token, 'Event B');
    expect(venueA.createdById).toBe(managerA.id);
    expect(venueB.createdById).toBe(managerB.id);

    const listA = await request(app).get('/api/venues?all=true').set(auth(managerA.token)).expect(200);
    expect(listA.body.data.map((v: { id: string }) => v.id)).toEqual([venueA.id]);

    const listB = await request(app).get('/api/venues?all=true').set(auth(managerB.token)).expect(200);
    expect(listB.body.data.map((v: { id: string }) => v.id)).toEqual([venueB.id]);

    const listAll = await request(app).get('/api/venues?all=true').set(auth(superAdmin.token)).expect(200);
    expect(listAll.body.data.map((v: { id: string }) => v.id).sort()).toEqual([venueA.id, venueB.id].sort());

    const publicList = await request(app).get('/api/venues').expect(200);
    expect(publicList.body.data.map((v: { id: string }) => v.id).sort()).toEqual([venueA.id, venueB.id].sort());
  });

  it('returns 403 when a Manager patches someone else\'s event', async () => {
    await seedSystemRoles(prisma);
    const managerA = await seedAdminUser(prisma, {
      email: 'a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const managerB = await seedAdminUser(prisma, {
      email: 'b@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const superAdmin = await seedSuperAdmin(prisma);

    const venueA = await createVenue(managerA.token, 'Event A');

    const denied = await request(app)
      .patch(`/api/venues/${venueA.id}`)
      .set(auth(managerB.token))
      .send({ name: 'Hijacked' });
    expectError(denied, 403, ErrorCodes.FORBIDDEN);

    await request(app)
      .patch(`/api/venues/${venueA.id}`)
      .set(auth(managerA.token))
      .send({ name: 'Event A renamed' })
      .expect(200);

    const asSuper = await request(app)
      .patch(`/api/venues/${venueA.id}`)
      .set(auth(superAdmin.token))
      .send({ name: 'Owned by Super' })
      .expect(200);
    expect(asSuper.body.data.name).toBe('Owned by Super');
  });

  it('scopes the tickets list to the event owner, but not door check-in', async () => {
    await seedSystemRoles(prisma);
    const managerA = await seedAdminUser(prisma, {
      email: 'a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const managerB = await seedAdminUser(prisma, {
      email: 'b@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const superAdmin = await seedSuperAdmin(prisma);

    const venueA = await createVenue(managerA.token, 'Event A');
    const zone = await request(app)
      .post('/api/zones')
      .set(auth(managerA.token))
      .send({ venueId: venueA.id, name: 'Hall', price: 25, capacity: 10 })
      .expect(201);
    const { ticketId } = await registerTicket(app, venueA.id, zone.body.data.id);

    const listB = await request(app).get('/api/tickets').set(auth(managerB.token)).expect(200);
    expect(listB.body.data).toEqual([]);

    const filtered = await request(app)
      .get(`/api/tickets?venueId=${venueA.id}`)
      .set(auth(managerB.token));
    expectError(filtered, 403, ErrorCodes.FORBIDDEN);

    const listA = await request(app).get('/api/tickets').set(auth(managerA.token)).expect(200);
    expect(listA.body.data.map((t: { id: string }) => t.id)).toEqual([ticketId]);

    const listAll = await request(app).get('/api/tickets').set(auth(superAdmin.token)).expect(200);
    expect(listAll.body.data.map((t: { id: string }) => t.id)).toEqual([ticketId]);

    // Door staff are not event owners: tickets.checkin works on any event, so manager B
    // gets past access control and is stopped only by the ticket itself (still unpaid).
    const checkinOtherEvent = await request(app)
      .post(`/api/tickets/${ticketId}/checkin`)
      .set(auth(managerB.token));
    expectError(checkinOtherEvent, 409, ErrorCodes.TICKET_NOT_CONFIRMED);

    const zoneDenied = await request(app)
      .post('/api/zones')
      .set(auth(managerB.token))
      .send({ venueId: venueA.id, name: 'Intruder', price: 10, capacity: 5 });
    expectError(zoneDenied, 403, ErrorCodes.FORBIDDEN);
  });

  it('treats an event with no owner as Super Admin-only', async () => {
    await seedSystemRoles(prisma);
    const manager = await seedAdminUser(prisma, {
      email: 'a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const superAdmin = await seedSuperAdmin(prisma);

    const orphan = await prisma.venue.create({
      data: {
        name: 'Orphan',
        slug: 'orphan-event',
        date: futureEventDate(),
        active: true,
      },
    });

    const listManager = await request(app).get('/api/venues?all=true').set(auth(manager.token)).expect(200);
    expect(listManager.body.data).toEqual([]);

    const listSuper = await request(app).get('/api/venues?all=true').set(auth(superAdmin.token)).expect(200);
    expect(listSuper.body.data.map((v: { id: string }) => v.id)).toEqual([orphan.id]);

    const denied = await request(app)
      .patch(`/api/venues/${orphan.id}`)
      .set(auth(manager.token))
      .send({ name: 'Claimed' });
    expectError(denied, 403, ErrorCodes.FORBIDDEN);

    await request(app)
      .patch(`/api/venues/${orphan.id}`)
      .set(auth(superAdmin.token))
      .send({ name: 'Adopted' })
      .expect(200);
  });

  it('keeps events and tickets even for Super Admin', async () => {
    await seedSystemRoles(prisma);
    const manager = await seedAdminUser(prisma, {
      email: 'a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const superAdmin = await seedSuperAdmin(prisma);
    const venue = await createVenue(superAdmin.token, 'To delete');
    const zone = await request(app)
      .post('/api/zones')
      .set(auth(superAdmin.token))
      .send({ venueId: venue.id, name: 'Hall', price: 25, capacity: 10 })
      .expect(201);
    await registerTicket(app, venue.id, zone.body.data.id);

    const denied = await request(app).delete(`/api/venues/${venue.id}`).set(auth(manager.token));
    expect(denied.status).toBe(404);

    await request(app).delete(`/api/venues/${venue.id}`).set(auth(superAdmin.token)).expect(404);
    expect(await prisma.venue.findUnique({ where: { id: venue.id } })).not.toBeNull();
    expect(await prisma.ticket.count({ where: { venueId: venue.id } })).toBe(1);
    expect(await prisma.zone.count({ where: { venueId: venue.id } })).toBe(1);
  });

  it('lets a role with events.viewall read every event but change only its own', async () => {
    await seedSystemRoles(prisma);
    await prisma.adminRole.create({
      data: {
        slug: 'supervisor',
        name: 'Supervisor',
        permissions: ['events.view', 'events.viewall', 'events.create', 'events.edit', 'tickets.view'],
      },
    });
    const owner = await seedAdminUser(prisma, {
      email: 'owner-a@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'manager',
    });
    const supervisor = await seedAdminUser(prisma, {
      email: 'supervisor@test.local',
      password: TEST_ADMIN_PASSWORD,
      roleSlug: 'supervisor',
    });

    const foreign = await createVenue(owner.token, 'Foreign event');
    const own = await createVenue(supervisor.token, 'Own event');

    const list = await request(app).get('/api/venues?all=true').set(auth(supervisor.token)).expect(200);
    expect(list.body.data.map((v: { id: string }) => v.id).sort()).toEqual([foreign.id, own.id].sort());

    await request(app).get(`/api/tickets?venueId=${foreign.id}`).set(auth(supervisor.token)).expect(200);
    await request(app).get('/api/tickets').set(auth(supervisor.token)).expect(200);

    const denied = await request(app)
      .patch(`/api/venues/${foreign.id}`)
      .set(auth(supervisor.token))
      .send({ name: 'Hijacked' });
    expectError(denied, 403, ErrorCodes.FORBIDDEN);

    // The owner without the permission still sees only their own event.
    const ownerList = await request(app).get('/api/venues?all=true').set(auth(owner.token)).expect(200);
    expect(ownerList.body.data.map((v: { id: string }) => v.id)).toEqual([foreign.id]);
  });
});
