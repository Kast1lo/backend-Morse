import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { RoomsService } from '../src/modules/rooms/rooms.service';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';
import {
  daysFromNow,
  roomsApi,
  setPro,
  type TestUser,
  users,
} from './utils/rooms';

/** Every test follows docs/rooms-spec.md; section numbers refer to it. */
describe('Rooms (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let rooms: ReturnType<typeof roomsApi>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    // Many users are registered here: lift the per-IP limit (it has its own tests).
    app = await createTestApp({ throttle: { ttl: 60_000, limit: 100_000 } });
    rooms = roomsApi(app);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  const fill = async (owner: TestUser, id: string, count: number) => {
    for (const u of await users(app, count)) await rooms.add(owner, id, u);
  };

  describe('creating and viewing', () => {
    it('the creator is owner and member; a Free user gets 6 seats', async () => {
      const owner = await registerUser(app);
      const res = await rooms.create(owner, '  Вечер  ').expect(201);
      expect(res.body.room).toMatchObject({
        kind: 'ROOM',
        title: 'Вечер',
        ownerId: owner.user.id,
        myRole: 'OWNER',
        isMember: true,
        members: [{ id: owner.user.id, role: 'OWNER' }],
        limit: { max: 6, used: 1, basis: 'free', graceUntil: null },
        payment: { paidUntil: null, priceRub: 199 },
      });
    });

    it('rooms show up in my room list and in my conversations', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner, [], 'Listed');
      const list = await http()
        .get('/api/rooms')
        .set('Cookie', owner.cookie)
        .expect(200);
      expect(list.body.rooms.map((r: { id: string }) => r.id)).toContain(id);
      const convs = await http()
        .get('/api/conversations')
        .set('Cookie', owner.cookie);
      expect(convs.body.conversations).toEqual([
        expect.objectContaining({ id, kind: 'ROOM', title: 'Listed' }),
      ]);
    });

    it('the owner renames the room', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      const res = await http()
        .patch(`/api/rooms/${id}`)
        .set('Cookie', owner.cookie)
        .send({ title: 'New name' })
        .expect(200);
      expect(res.body.room.title).toBe('New name');
    });

    it('there is no limit on how many rooms one can create (§12)', async () => {
      const owner = await registerUser(app);
      for (let i = 0; i < 8; i++) await rooms.create(owner).expect(201);
    });
  });

  describe('invitations and seats (§1, §7, §12)', () => {
    it('an invite takes no seat until accepted; the invitee sees it in their list', async () => {
      const [owner, guest] = await users(app, 2);
      const id = await rooms.room(owner);
      const invite = (await rooms.invite(owner, id, guest).expect(201)).body
        .invite;
      expect(invite).toMatchObject({
        room: { id, title: 'Room' },
        invitee: { id: guest.user.id },
        inviter: { id: owner.user.id },
      });
      expect((await rooms.limit(owner, id)).used).toBe(1);

      const mine = await http()
        .get('/api/rooms/invites')
        .set('Cookie', guest.cookie)
        .expect(200);
      expect(mine.body.invites.map((i: { id: string }) => i.id)).toEqual([
        invite.id,
      ]);

      const joined = await rooms.accept(guest, invite.id).expect(200);
      expect(joined.body.room).toMatchObject({
        isMember: true,
        myRole: 'MEMBER',
      });
      expect((await rooms.limit(owner, id)).used).toBe(2);
    });

    it('invites can be declined by the invitee and cancelled by the owner', async () => {
      const [owner, a, b] = await users(app, 3);
      const id = await rooms.room(owner);
      const ia = (await rooms.invite(owner, id, a)).body.invite.id;
      const ib = (await rooms.invite(owner, id, b)).body.invite.id;
      await http()
        .post(`/api/rooms/invites/${ia}/decline`)
        .set('Cookie', a.cookie)
        .expect(204);
      await http()
        .delete(`/api/rooms/${id}/invites/${ib}`)
        .set('Cookie', owner.cookie)
        .expect(204);
      await rooms.accept(a, ia).expect(404);
      await rooms.accept(b, ib).expect(404);
    });

    it('cannot invite a member again, nor invite someone twice', async () => {
      const [owner, a, b] = await users(app, 3);
      const id = await rooms.room(owner, [a]);
      await rooms.invite(owner, id, a).expect(409);
      await rooms.invite(owner, id, b).expect(201);
      await rooms.invite(owner, id, b).expect(409);
    });

    it('a full Free room (6) refuses new invites', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      await fill(owner, id, 5);
      const extra = await registerUser(app);
      const res = await rooms.invite(owner, id, extra).expect(409);
      expect(res.body.message).toBe('The room is full');
    });

    it('the limit is checked again on accepting: pending invites cannot overfill the room', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      await fill(owner, id, 4);
      const [x, y] = await users(app, 2);
      const ix = (await rooms.invite(owner, id, x).expect(201)).body.invite.id;
      const iy = (await rooms.invite(owner, id, y).expect(201)).body.invite.id;
      await rooms.accept(x, ix).expect(200);
      await rooms.accept(y, iy).expect(409);
      expect((await rooms.limit(owner, id)).used).toBe(6);
    });

    it('accepting at the same moment cannot exceed the limit (atomic check)', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      await fill(owner, id, 4);
      const guests = await users(app, 6);
      const invites: string[] = [];
      for (const g of guests)
        invites.push((await rooms.invite(owner, id, g)).body.invite.id);
      const results = await Promise.all(
        guests.map((g, i) => rooms.accept(g, invites[i])),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(1);
      expect(results.filter((r) => r.status === 409)).toHaveLength(5);
      expect((await rooms.limit(owner, id)).used).toBe(6);
    });
  });

  describe('owner and members (§2, §10)', () => {
    it('the owner can leave: ownership stays, others keep talking, the owner still manages', async () => {
      const [owner, a, b] = await users(app, 3);
      const id = await rooms.room(owner, [a]);
      await rooms.leave(owner, id).expect(204);
      const view = (await rooms.get(owner, id).expect(200)).body.room;
      expect(view).toMatchObject({
        ownerId: owner.user.id,
        myRole: 'OWNER',
        isMember: false,
      });
      expect(view.members.map((m: { id: string }) => m.id)).toEqual([
        a.user.id,
      ]);
      await rooms.invite(owner, id, b).expect(201);
      // ...and comes back by joining, without an invite.
      await rooms.join(owner, id).expect(200);
      expect((await rooms.limit(owner, id)).used).toBe(2);
    });

    it('only the owner can join without an invite', async () => {
      const [owner, stranger] = await users(app, 2);
      const id = await rooms.room(owner);
      await rooms.join(stranger, id).expect(404);
    });

    it('a member who leaves loses access to the room', async () => {
      const [owner, a] = await users(app, 2);
      const id = await rooms.room(owner, [a]);
      await rooms.leave(a, id).expect(204);
      await rooms.get(a, id).expect(404);
    });

    it('admins invite and remove plain members, but not admins, the owner, settings or ownership', async () => {
      const [owner, admin, admin2, member, outsider] = await users(app, 5);
      const id = await rooms.room(owner, [admin, admin2, member]);
      await rooms.setRole(owner, id, admin, 'ADMIN').expect(200);
      await rooms.setRole(owner, id, admin2, 'ADMIN').expect(200);

      await rooms.invite(admin, id, outsider).expect(201);
      await rooms.remove(admin, id, admin2).expect(403);
      await rooms.remove(admin, id, owner).expect(403);
      await rooms.setRole(admin, id, member, 'ADMIN').expect(403);
      await http()
        .patch(`/api/rooms/${id}`)
        .set('Cookie', admin.cookie)
        .send({ title: 'mine' })
        .expect(403);
      await rooms.delete(admin, id).expect(403);
      await rooms.offer(admin, id, member).expect(403);
      await rooms.remove(admin, id, member).expect(204);
    });

    it('plain members manage nothing', async () => {
      const [owner, a, b, c] = await users(app, 4);
      const id = await rooms.room(owner, [a, b]);
      await rooms.invite(a, id, c).expect(403);
      await rooms.remove(a, id, b).expect(403);
      await http()
        .get(`/api/rooms/${id}/invites`)
        .set('Cookie', a.cookie)
        .expect(403);
    });

    it("the owner's role cannot be changed", async () => {
      const [owner, a] = await users(app, 2);
      const id = await rooms.room(owner, [a]);
      await rooms.setRole(owner, id, owner, 'MEMBER').expect(409);
    });
  });

  describe('Pro limits (§3, §4, §6, §11, §13)', () => {
    it("§13.1-2: a Pro owner's first room gets 11, the second 6", async () => {
      const owner = await registerUser(app);
      await setPro(prisma, owner, 30);
      const first = await rooms.room(owner);
      const second = await rooms.room(owner);
      expect(await rooms.limit(owner, first)).toMatchObject({
        max: 11,
        basis: 'primary',
      });
      expect(await rooms.limit(owner, second)).toMatchObject({
        max: 6,
        basis: 'free',
      });
    });

    it('§3: rooms created before Pro — the oldest becomes the primary one', async () => {
      const owner = await registerUser(app);
      const older = await rooms.room(owner);
      const newer = await rooms.room(owner);
      expect((await rooms.limit(owner, older)).max).toBe(6);
      await setPro(prisma, owner, 30);
      expect((await rooms.limit(owner, older)).basis).toBe('primary');
      expect((await rooms.limit(owner, newer)).basis).toBe('free');
    });

    it('§13.6: the owner leaving the primary room keeps it at 11', async () => {
      const [owner, a] = await users(app, 2);
      await setPro(prisma, owner, 30);
      const id = await rooms.room(owner, [a]);
      await rooms.leave(owner, id).expect(204);
      expect(await rooms.limit(a, id)).toMatchObject({
        max: 11,
        basis: 'primary',
      });
    });

    it('§13.3-5: support by a Pro member, grace when they leave, a new supporter', async () => {
      const [owner, b, c] = await users(app, 3);
      await setPro(prisma, owner, 30);
      await setPro(prisma, b, 30);
      await setPro(prisma, c, 30);
      await rooms.room(owner); // the primary one
      const id = await rooms.room(owner, [b, c]);
      expect((await rooms.limit(owner, id)).max).toBe(6);

      await rooms.support(b, id).expect(200);
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 11,
        basis: 'supporter',
      });

      await rooms.leave(b, id).expect(204);
      const grace = await rooms.limit(owner, id);
      expect(grace).toMatchObject({ max: 11, basis: 'grace' });
      const days =
        (new Date(grace.graceUntil!).getTime() - Date.now()) / 86_400_000;
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThanOrEqual(7);

      await rooms.support(c, id).expect(200);
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 11,
        basis: 'supporter',
        graceUntil: null,
      });
    });

    it('§13.9: one Pro user supports only one extra room at a time', async () => {
      const [o1, o2, b] = await users(app, 3);
      await setPro(prisma, b, 30);
      const r1 = await rooms.room(o1, [b]);
      const r2 = await rooms.room(o2, [b]);
      await rooms.support(b, r1).expect(200);
      const res = await rooms.support(b, r2).expect(409);
      expect(res.body.message).toBe('You already support another room');
      // Stopping frees them for another room.
      await rooms.stopSupport(b, r1).expect(204);
      await rooms.support(b, r2).expect(200);
    });

    it('§4-§5: supporting needs active Pro and membership; the owner cannot support their own room', async () => {
      const [owner, free, pro, outsider] = await users(app, 4);
      await setPro(prisma, owner, 30);
      await setPro(prisma, pro, 30);
      await setPro(prisma, outsider, 30);
      await rooms.room(owner);
      const id = await rooms.room(owner, [free, pro]);
      await rooms.support(free, id).expect(403);
      await rooms.support(owner, id).expect(409);
      await rooms.support(outsider, id).expect(404);
      await rooms.support(pro, id).expect(200);
    });

    it('§5: one active supporter at a time; the owner can ask another member, who replaces them on accepting', async () => {
      const [owner, b, c] = await users(app, 3);
      await setPro(prisma, b, 30);
      await setPro(prisma, c, 30);
      const id = await rooms.room(owner, [b, c]);
      await rooms.support(b, id).expect(200);
      await rooms.support(c, id).expect(409);

      await rooms.requestSupport(owner, id, c).expect(200);
      await rooms.support(c, id).expect(200);
      const view = (await rooms.get(owner, id)).body.room;
      expect(view.supporterId).toBe(c.user.id);
      expect(view.limit.basis).toBe('supporter');
      // B was replaced, so B is free to support another room now.
      const otherOwner = await registerUser(app);
      const other = await rooms.room(otherOwner, [b]);
      await rooms.support(b, other).expect(200);
    });

    it("§5: the supporter's Pro ending ends the support, with grace", async () => {
      const [owner, b] = await users(app, 2);
      await setPro(prisma, b, 30);
      const id = await rooms.room(owner, [b]);
      await rooms.support(b, id).expect(200);
      await setPro(prisma, b, -2);
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 11,
        basis: 'grace',
      });
      await setPro(prisma, b, -8);
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 6,
        basis: 'free',
      });
    });

    it('§13.7: the owner cancels Pro: grace after the paid period, then Free', async () => {
      const owner = await registerUser(app);
      await setPro(prisma, owner, 30);
      const id = await rooms.room(owner);
      await setPro(prisma, owner, -3);
      expect((await rooms.limit(owner, id)).basis).toBe('grace');
      await setPro(prisma, owner, -7.01);
      expect((await rooms.limit(owner, id)).basis).toBe('free');
    });

    it('§13.8: a separately paid room gets 11 with no Pro member', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      await app
        .get(RoomsService)
        .setRoomPaidUntil(id, owner.user.id, daysFromNow(30));
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 11,
        basis: 'paid',
      });
      const view = (await rooms.get(owner, id)).body.room;
      expect(new Date(view.payment.paidUntil).getTime()).toBeGreaterThan(
        Date.now(),
      );
    });

    it('§7 / §13.10: dropping from 11 to 6 removes nobody, but nobody new gets in', async () => {
      const [owner, b] = await users(app, 2);
      await setPro(prisma, b, 30);
      const id = await rooms.room(owner, [b]);
      await rooms.support(b, id).expect(200);
      await fill(owner, id, 8); // 10 members
      await setPro(prisma, b, -30); // support gone, grace long over
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 6,
        used: 10,
        basis: 'free',
      });

      const late = await registerUser(app);
      await rooms.invite(owner, id, late).expect(409);

      // Below 6 again: invitations work up to 6.
      const view = (await rooms.get(owner, id)).body.room;
      const others = view.members.filter(
        (m: { id: string }) => m.id !== owner.user.id,
      );
      for (const m of others.slice(0, 5)) {
        await http()
          .delete(`/api/rooms/${id}/members/${m.id}`)
          .set('Cookie', owner.cookie)
          .expect(204);
      }
      expect((await rooms.limit(owner, id)).used).toBe(5);
      await rooms.add(owner, id, late);
      await rooms.invite(owner, id, await registerUser(app)).expect(409);
    });

    it('§12: the backend ignores anything the client says about Pro', async () => {
      const owner = await registerUser(app);
      await http()
        .post('/api/rooms')
        .set('Cookie', owner.cookie)
        .send({ title: 'x', limit: 11, isPro: true })
        .expect(400);
      await http()
        .patch('/api/users/me')
        .set('Cookie', owner.cookie)
        .send({ proUntil: '2099-01-01' })
        .expect(400);
      const user = await prisma.user.findUniqueOrThrow({
        where: { id: owner.user.id },
      });
      expect(user.proUntil).toBeNull();
    });
  });

  describe('ownership transfer (§8)', () => {
    it('the new owner confirms; the old one loses the rights and their payment; Pro is recomputed', async () => {
      const [owner, heir] = await users(app, 2);
      const primary = await rooms.room(owner);
      const id = await rooms.room(owner, [heir]);
      await app
        .get(RoomsService)
        .setRoomPaidUntil(id, owner.user.id, daysFromNow(30));
      await setPro(prisma, heir, 30);

      await rooms.offer(owner, id, heir).expect(200);
      expect((await rooms.get(heir, id)).body.room.pendingOwnerId).toBe(
        heir.user.id,
      );
      const res = await rooms.acceptOwnership(heir, id).expect(200);
      expect(res.body.room).toMatchObject({
        ownerId: heir.user.id,
        myRole: 'OWNER',
        pendingOwnerId: null,
        payment: { paidUntil: null },
        // The heir had no room: this becomes their primary one, and their Pro covers it.
        limit: { max: 11, basis: 'primary' },
      });

      expect((await rooms.get(owner, id)).body.room.myRole).toBe('MEMBER');
      await rooms.delete(owner, id).expect(403);
      // The old owner keeps their own primary room.
      const me = await prisma.user.findUniqueOrThrow({
        where: { id: owner.user.id },
      });
      expect(me.primaryRoomId).toBe(primary);
    });

    it('losing a paid basis on transfer starts grace (§6)', async () => {
      const [owner, heir] = await users(app, 2);
      await rooms.room(owner);
      const id = await rooms.room(owner, [heir]);
      await app
        .get(RoomsService)
        .setRoomPaidUntil(id, owner.user.id, daysFromNow(30));
      await rooms.offer(owner, id, heir).expect(200);
      await rooms.acceptOwnership(heir, id).expect(200);
      // heir has no Pro: the room is their primary one but gives nothing; grace keeps 11.
      expect(await rooms.limit(heir, id)).toMatchObject({
        max: 11,
        basis: 'grace',
      });
    });

    it('transferring the primary room frees the slot: the next oldest room takes it', async () => {
      const [owner, heir] = await users(app, 2);
      await setPro(prisma, owner, 30);
      const first = await rooms.room(owner, [heir]);
      const second = await rooms.room(owner);
      await rooms.offer(owner, first, heir).expect(200);
      await rooms.acceptOwnership(heir, first).expect(200);
      expect(await rooms.limit(owner, second)).toMatchObject({
        max: 11,
        basis: 'primary',
      });
    });

    it('only to a member; nobody else can accept; either side can call it off', async () => {
      const [owner, a, b, outsider] = await users(app, 4);
      const id = await rooms.room(owner, [a, b]);
      await rooms.offer(owner, id, outsider).expect(404);
      await rooms.offer(owner, id, a).expect(200);
      await rooms.acceptOwnership(b, id).expect(404);
      await http()
        .delete(`/api/rooms/${id}/ownership-offer`)
        .set('Cookie', a.cookie)
        .expect(204);
      await rooms.acceptOwnership(a, id).expect(404);
    });

    it('a supporter who takes over stops being the supporter (§5)', async () => {
      const [owner, b] = await users(app, 2);
      await setPro(prisma, b, 30);
      await rooms.room(b); // b already has a primary room
      const id = await rooms.room(owner, [b]);
      await rooms.support(b, id).expect(200);
      await rooms.offer(owner, id, b).expect(200);
      const view = (await rooms.acceptOwnership(b, id).expect(200)).body.room;
      expect(view.supporterId).toBeNull();
      expect(view.limit.basis).toBe('grace');
    });
  });

  describe('deleting (§9)', () => {
    it('only the owner deletes; invites go too; the primary slot moves to the next room', async () => {
      const [owner, a, invited] = await users(app, 3);
      await setPro(prisma, owner, 30);
      const first = await rooms.room(owner, [a]);
      const second = await rooms.room(owner);
      const inviteId = (await rooms.invite(owner, first, invited)).body.invite
        .id;
      await rooms.delete(a, first).expect(403);
      await rooms.delete(owner, first).expect(204);
      await rooms.get(a, first).expect(404);
      await rooms.accept(invited, inviteId).expect(404);
      expect((await rooms.limit(owner, second)).basis).toBe('primary');
    });

    it('deleting a supported room frees the supporter for another room', async () => {
      const [o1, o2, b] = await users(app, 3);
      await setPro(prisma, b, 30);
      const r1 = await rooms.room(o1, [b]);
      const r2 = await rooms.room(o2, [b]);
      await rooms.support(b, r1).expect(200);
      await rooms.delete(o1, r1).expect(204);
      await rooms.support(b, r2).expect(200);
    });

    it('a room owner cannot delete their account until the rooms are handed over or deleted', async () => {
      const owner = await registerUser(app);
      const id = await rooms.room(owner);
      const res = await http()
        .post('/api/auth/delete-account')
        .set('Cookie', owner.cookie)
        .send({ password: owner.credentials.password })
        .expect(409);
      expect(res.body.message).toBe(
        'Transfer or delete the rooms you own before deleting your account',
      );
      // Still signed in.
      await http().get('/api/auth/me').set('Cookie', owner.cookie).expect(200);
      await rooms.delete(owner, id).expect(204);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', owner.cookie)
        .send({ password: owner.credentials.password })
        .expect(204);
    });

    it("a supporter deleting their account starts the room's grace", async () => {
      const [owner, b] = await users(app, 2);
      await setPro(prisma, b, 30);
      const id = await rooms.room(owner, [b]);
      await rooms.support(b, id).expect(200);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', b.cookie)
        .send({ password: b.credentials.password })
        .expect(204);
      expect(await rooms.limit(owner, id)).toMatchObject({
        max: 11,
        basis: 'grace',
      });
    });
  });
});
