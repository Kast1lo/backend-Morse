import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { Socket } from 'socket.io-client';
import type { PrismaClient } from '../src/generated/prisma/client';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';
import {
  ask,
  collect,
  connectLive,
  listen,
  next,
  openDirect,
  sleep,
} from './utils/live';
import { roomsApi, setPro, users } from './utils/rooms';

const SOME_ID = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';

describe('Rooms security (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let rooms: ReturnType<typeof roomsApi>;
  let url: string;
  const sockets: Socket[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({ throttle: { ttl: 60_000, limit: 100_000 } });
    rooms = roomsApi(app);
    url = await listen(app);
  });

  afterEach(() => {
    while (sockets.length) sockets.pop()!.close();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('every route needs a session', () => {
    it.each([
      ['post', '/api/rooms'],
      ['get', '/api/rooms'],
      ['get', '/api/rooms/invites'],
      ['get', `/api/rooms/${SOME_ID}`],
      ['patch', `/api/rooms/${SOME_ID}`],
      ['delete', `/api/rooms/${SOME_ID}`],
      ['post', `/api/rooms/${SOME_ID}/invites`],
      ['post', `/api/rooms/invites/${SOME_ID}/accept`],
      ['post', `/api/rooms/${SOME_ID}/join`],
      ['post', `/api/rooms/${SOME_ID}/leave`],
      ['post', `/api/rooms/${SOME_ID}/support`],
      ['post', `/api/rooms/${SOME_ID}/ownership-offer/accept`],
    ] as const)('%s %s → 401', async (method, path) => {
      await http()[method](path).expect(401);
    });
  });

  describe('outsiders learn nothing', () => {
    it("someone else's room answers exactly like a missing one, for every action", async () => {
      const [owner, outsider, someone] = await users(app, 3);
      const id = await rooms.room(owner);
      const missing = await rooms.get(outsider, SOME_ID).expect(404);
      const hidden = await rooms.get(outsider, id).expect(404);
      expect(hidden.body).toEqual(missing.body);

      await rooms.invite(outsider, id, someone).expect(404);
      await rooms.leave(outsider, id).expect(404);
      await rooms.join(outsider, id).expect(404);
      await rooms.delete(outsider, id).expect(404);
      await rooms.offer(outsider, id, someone).expect(404);
      await http()
        .get(`/api/rooms/${id}/invites`)
        .set('Cookie', outsider.cookie)
        .expect(404);
    });

    it('malformed ids answer 404', async () => {
      const u = await registerUser(app);
      for (const bad of ['not-a-uuid', '1', "1' OR '1'='1"]) {
        await http()
          .get(`/api/rooms/${encodeURIComponent(bad)}`)
          .set('Cookie', u.cookie)
          .expect(404);
      }
    });

    it("nobody can accept or decline someone else's invite", async () => {
      const [owner, invited, thief] = await users(app, 3);
      const id = await rooms.room(owner);
      const inviteId = (await rooms.invite(owner, id, invited)).body.invite.id;
      await rooms.accept(thief, inviteId).expect(404);
      await http()
        .post(`/api/rooms/invites/${inviteId}/decline`)
        .set('Cookie', thief.cookie)
        .expect(404);
      await rooms.accept(invited, inviteId).expect(200);
    });

    it('cannot cancel an invite through another room', async () => {
      const [owner, attacker, invited] = await users(app, 3);
      const target = await rooms.room(owner);
      const inviteId = (await rooms.invite(owner, target, invited)).body.invite
        .id;
      const mine = await rooms.room(attacker);
      await http()
        .delete(`/api/rooms/${mine}/invites/${inviteId}`)
        .set('Cookie', attacker.cookie)
        .expect(404);
      await rooms.accept(invited, inviteId).expect(200);
    });

    it('hidden users cannot be invited by strangers (same answer as a missing user)…', async () => {
      const [owner, hidden] = await users(app, 2);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', hidden.cookie)
        .send({ discoverable: false })
        .expect(200);
      const id = await rooms.room(owner);
      const hiddenRes = await rooms.invite(owner, id, hidden).expect(404);
      const missingRes = await http()
        .post(`/api/rooms/${id}/invites`)
        .set('Cookie', owner.cookie)
        .send({ username: 'nobody_here_42' })
        .expect(404);
      expect(hiddenRes.body).toEqual(missingRes.body);
    });

    it('…but can be by someone they already talk to', async () => {
      const [owner, hidden] = await users(app, 2);
      await openDirect(app, owner.cookie, hidden.credentials.username);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', hidden.cookie)
        .send({ discoverable: false })
        .expect(200);
      const id = await rooms.room(owner);
      await rooms.invite(owner, id, hidden).expect(201);
    });

    it('payment details are shown to the owner only; support requests not to plain members', async () => {
      const [owner, admin, member, asked] = await users(app, 4);
      await setPro(prisma, asked, 30);
      const id = await rooms.room(owner, [admin, member, asked]);
      await rooms.setRole(owner, id, admin, 'ADMIN').expect(200);
      await rooms.requestSupport(owner, id, asked).expect(200);

      expect((await rooms.get(owner, id)).body.room.payment).toBeDefined();
      const forAdmin = (await rooms.get(admin, id)).body.room;
      expect(forAdmin.payment).toBeUndefined();
      expect(forAdmin.supportRequestId).toBe(asked.user.id);
      const forMember = (await rooms.get(member, id)).body.room;
      expect(forMember.payment).toBeUndefined();
      expect(forMember.supportRequestId).toBeNull();
      expect((await rooms.get(asked, id)).body.room.supportRequestId).toBe(
        asked.user.id,
      );
    });

    it('member lists are public profiles: no emails, no subscription dates', async () => {
      const [owner, a] = await users(app, 2);
      await setPro(prisma, a, 30);
      const id = await rooms.room(owner, [a]);
      const text = JSON.stringify((await rooms.get(owner, id)).body);
      expect(text).not.toContain(a.credentials.email);
      expect(text).not.toContain('proUntil');
    });
  });

  describe('hostile input', () => {
    it.each([
      ['an empty title', { title: '   ' }],
      ['a too long title', { title: 'x'.repeat(65) }],
      ['a bidi override in the title', { title: 'abc\u202Edef' }],
      ['a newline in the title', { title: 'a\nb' }],
      ['an owner field', { title: 'x', ownerId: SOME_ID }],
      ['a kind field', { title: 'x', kind: 'DIRECT' }],
      ['a paid date', { title: 'x', paidUntil: '2099-01-01' }],
      ['a grace date', { title: 'x', graceUntil: '2099-01-01' }],
      ['a supporter', { title: 'x', supporterId: SOME_ID }],
    ])('creating a room with %s → 400', async (_name, body) => {
      const u = await registerUser(app);
      await http()
        .post('/api/rooms')
        .set('Cookie', u.cookie)
        .send(body)
        .expect(400);
    });

    it('renaming cannot touch anything else', async () => {
      const u = await registerUser(app);
      const id = await rooms.room(u);
      await http()
        .patch(`/api/rooms/${id}`)
        .set('Cookie', u.cookie)
        .send({ title: 'ok', paidUntil: '2099-01-01' })
        .expect(400);
    });

    it.each(['OWNER', 'admin', 'SUPERUSER', ''])(
      'role %j cannot be given',
      async (role) => {
        const [owner, a] = await users(app, 2);
        const id = await rooms.room(owner, [a]);
        await rooms.setRole(owner, id, a, role).expect(400);
      },
    );

    it('state-changing requests from another site are refused', async () => {
      const u = await registerUser(app);
      await http()
        .post('/api/rooms')
        .set('Cookie', u.cookie)
        .set('Origin', 'https://evil.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ title: 'x' })
        .expect(403);
    });
  });

  describe('live: leaving a room ends access at once', () => {
    async function liveRoom() {
      const [owner, a, b] = await users(app, 3);
      const id = await rooms.room(owner, [a, b]);
      const so = await connectLive(url, { cookie: owner.cookie });
      const sa = await connectLive(url, { cookie: a.cookie });
      const sb = await connectLive(url, { cookie: b.cookie });
      sockets.push(so, sa, sb);
      for (const s of [so, sa, sb])
        expect(await ask(s, 'join', { conv: id })).toMatchObject({ ok: true });
      return { owner, a, b, id, so, sa, sb };
    }

    it('all members see each other type in a room', async () => {
      const { a, id, so, sa, sb } = await liveRoom();
      const seenByOwner = next(so, 'typed');
      const seenByB = next(sb, 'typed');
      await ask(sa, 'type', {
        conv: id,
        seq: 1,
        ops: [{ at: 0, insert: 'hi' }],
        cursor: 2,
      });
      expect((await seenByOwner).author).toBe(a.user.id);
      expect((await seenByB).author).toBe(a.user.id);
    });

    it('a removed member is taken out of the live conversation and receives nothing more', async () => {
      const { owner, b, id, sa, sb } = await liveRoom();
      const removed = next(sb, 'removed');
      const presence = next(sa, 'presence');
      await rooms.remove(owner, id, b).expect(204);
      expect(await removed).toEqual({ conv: id });
      expect(await presence).toEqual({
        conv: id,
        user: b.user.id,
        here: false,
      });

      const typed = collect(sb, 'typed');
      await ask(sa, 'type', {
        conv: id,
        seq: 1,
        ops: [{ at: 0, insert: 'secret' }],
        cursor: 6,
      });
      await sleep(150);
      expect(typed).toEqual([]);
      expect(
        await ask(sb, 'type', { conv: id, seq: 1, ops: [], cursor: 0 }),
      ).toEqual({
        error: 'not_joined',
      });
      expect(await ask(sb, 'join', { conv: id })).toEqual({
        error: 'not_found',
      });
    });

    it('leaving works the same way', async () => {
      const { a, id, sa } = await liveRoom();
      const removed = next(sa, 'removed');
      await rooms.leave(a, id).expect(204);
      expect(await removed).toEqual({ conv: id });
      expect(await ask(sa, 'join', { conv: id })).toEqual({
        error: 'not_found',
      });
    });

    it('a deleted room closes for everyone', async () => {
      const { owner, id, so, sa, sb } = await liveRoom();
      const all = [
        next(so, 'removed'),
        next(sa, 'removed'),
        next(sb, 'removed'),
      ];
      await rooms.delete(owner, id).expect(204);
      expect(await Promise.all(all)).toEqual([
        { conv: id },
        { conv: id },
        { conv: id },
      ]);
    });

    it('an invited person sees nothing before accepting', async () => {
      const [owner, guest] = await users(app, 2);
      const id = await rooms.room(owner);
      await rooms.invite(owner, id, guest).expect(201);
      const sg = await connectLive(url, { cookie: guest.cookie });
      sockets.push(sg);
      expect(await ask(sg, 'join', { conv: id })).toEqual({
        error: 'not_found',
      });
    });
  });
});
