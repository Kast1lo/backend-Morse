import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

describe('Conversations (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  const http = () => request(app.getHttpServer());
  const open = (cookie: string, username: string) =>
    http()
      .post('/api/conversations/direct')
      .set('Cookie', cookie)
      .send({ username });

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('opens a direct conversation (201), then finds the same one from either side (200)', async () => {
    const a = await registerUser(app);
    const b = await registerUser(app);

    const created = await open(a.cookie, b.credentials.username).expect(201);
    const conv = created.body.conversation;
    expect(conv).toEqual({
      id: expect.any(String),
      kind: 'DIRECT',
      title: null,
      createdAt: expect.any(String),
      members: [
        expect.objectContaining({
          id: a.user.id,
          username: a.credentials.username,
        }),
        expect.objectContaining({
          id: b.user.id,
          username: b.credentials.username,
        }),
      ],
    });

    const again = await open(
      a.cookie,
      b.credentials.username.toUpperCase(),
    ).expect(200);
    expect(again.body.conversation.id).toBe(conv.id);
    const fromB = await open(b.cookie, a.credentials.username).expect(200);
    expect(fromB.body.conversation.id).toBe(conv.id);
  });

  it('opening at the same moment from both sides makes one conversation', async () => {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const results = await Promise.all([
      open(a.cookie, b.credentials.username),
      open(b.cookie, a.credentials.username),
      open(a.cookie, b.credentials.username),
    ]);
    const ids = new Set(results.map((r) => r.body.conversation?.id));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
  });

  it('lists my conversations and gets one by id', async () => {
    const me = await registerUser(app);
    const b = await registerUser(app);
    const c = await registerUser(app);
    const id1 = (await open(me.cookie, b.credentials.username)).body
      .conversation.id;
    const id2 = (await open(me.cookie, c.credentials.username)).body
      .conversation.id;

    const list = await http()
      .get('/api/conversations')
      .set('Cookie', me.cookie)
      .expect(200);
    expect(
      list.body.conversations
        .map((x: { id: string }) => x.id)
        .toSorted((x: string, y: string) => x.localeCompare(y)),
    ).toEqual(
      [id1, id2].toSorted((x: string, y: string) => x.localeCompare(y)),
    );
    await http()
      .get(`/api/conversations/${id1}`)
      .set('Cookie', me.cookie)
      .expect(200);
  });

  it('a user with no conversations gets an empty list', async () => {
    const { cookie } = await registerUser(app);
    const res = await http()
      .get('/api/conversations')
      .set('Cookie', cookie)
      .expect(200);
    expect(res.body.conversations).toEqual([]);
  });

  describe('rules and privacy', () => {
    it('cannot start a conversation with yourself', async () => {
      const a = await registerUser(app);
      await open(a.cookie, a.credentials.username).expect(400);
    });

    it('"who can message: nobody" refuses new conversations', async () => {
      const a = await registerUser(app);
      const closed = await registerUser(app);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', closed.cookie)
        .send({ whoCanMessage: 'NOBODY' })
        .expect(200);
      const res = await open(a.cookie, closed.credentials.username).expect(403);
      expect(res.body.message).toBe(
        'This user does not accept new conversations',
      );
    });

    it('...but conversations started before keep working', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const id = (await open(a.cookie, b.credentials.username).expect(201)).body
        .conversation.id;
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', b.cookie)
        .send({ whoCanMessage: 'NOBODY', discoverable: false })
        .expect(200);
      const res = await open(a.cookie, b.credentials.username).expect(200);
      expect(res.body.conversation.id).toBe(id);
    });

    it('a hidden user answers exactly like a missing one', async () => {
      const a = await registerUser(app);
      const hidden = await registerUser(app);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', hidden.cookie)
        .send({ discoverable: false })
        .expect(200);
      const hiddenRes = await open(
        a.cookie,
        hidden.credentials.username,
      ).expect(404);
      const missingRes = await open(a.cookie, 'nobody_at_all_42').expect(404);
      expect(hiddenRes.body).toEqual(missingRes.body);
    });

    it('members are public profiles: no email', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const res = await open(a.cookie, b.credentials.username).expect(201);
      const text = JSON.stringify(res.body);
      expect(text).not.toContain(b.credentials.email);
      expect(text).not.toContain(a.credentials.email);
    });

    it("someone else's conversation answers 404, like a missing one", async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const outsider = await registerUser(app);
      const id = (await open(a.cookie, b.credentials.username)).body
        .conversation.id;
      await http()
        .get(`/api/conversations/${id}`)
        .set('Cookie', outsider.cookie)
        .expect(404);
      await http()
        .get('/api/conversations/0192f3a4-5b6c-7d8e-9f01-23456789abcd')
        .set('Cookie', outsider.cookie)
        .expect(404);
      await http()
        .get('/api/conversations/not-a-uuid')
        .set('Cookie', outsider.cookie)
        .expect(404);
      const list = await http()
        .get('/api/conversations')
        .set('Cookie', outsider.cookie);
      expect(list.body.conversations).toEqual([]);
    });

    it.each([
      [{ username: 'x' }],
      [{ username: 'has space' }],
      [{ username: ['a', 'b'] }],
      [{}],
      [{ username: 'valid_name', kind: 'ROOM' }],
    ])('refuses a malformed request %j', async (body) => {
      const a = await registerUser(app);
      await http()
        .post('/api/conversations/direct')
        .set('Cookie', a.cookie)
        .send(body)
        .expect(400);
    });

    it.each([
      ['get', '/api/conversations'],
      ['post', '/api/conversations/direct'],
      ['get', '/api/conversations/0192f3a4-5b6c-7d8e-9f01-23456789abcd'],
    ] as const)('%s %s needs a session', async (method, path) => {
      await http()[method](path).expect(401);
    });

    it('deleting an account deletes its direct conversations', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const id = (await open(a.cookie, b.credentials.username)).body
        .conversation.id;
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', a.cookie)
        .send({ password: a.credentials.password })
        .expect(204);
      expect(await prisma.conversation.count({ where: { id } })).toBe(0);
      const list = await http()
        .get('/api/conversations')
        .set('Cookie', b.cookie);
      expect(list.body.conversations).toEqual([]);
    });
  });
});
