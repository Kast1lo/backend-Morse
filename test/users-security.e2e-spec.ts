import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import {
  loginBody,
  newCredentials,
  registerUser,
  sessionCookie,
} from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

describe('Profile and account security (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({
      env: { LOGIN_MAX_FAILURES: '3', LOGIN_LOCK_SEC: '60' },
    });
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('every profile route needs a session', () => {
    it.each([
      ['get', '/api/users/me'],
      ['patch', '/api/users/me'],
      ['patch', '/api/users/me/privacy'],
      ['get', '/api/users/search?q=abc'],
      ['get', '/api/users/someone'],
      ['post', '/api/auth/password'],
      ['post', '/api/auth/delete-account'],
    ] as const)('%s %s → 401', async (method, path) => {
      await http()[method](path).expect(401);
    });
  });

  describe('mass assignment', () => {
    it.each([
      ['email', 'stolen@example.com'],
      ['id', '00000000-0000-0000-0000-000000000000'],
      ['passwordHash', '$scrypt$x'],
      ['createdAt', '2000-01-01T00:00:00Z'],
      ['discoverable', false],
      ['privacy', { discoverable: false }],
    ])('PATCH /users/me refuses %s', async (field, value) => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ [field]: value })
        .expect(400);
    });

    it.each([
      ['username', 'hacker'],
      ['email', 'stolen@example.com'],
      ['bio', 'x'],
    ])('PATCH /users/me/privacy refuses %s', async (field, value) => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', cookie)
        .send({ [field]: value })
        .expect(400);
    });
  });

  describe('impersonation', () => {
    it.each(['admin', 'Support', 'morse', 'admin_1', 'me', 'search'])(
      'reserved username %s cannot be registered',
      async (username) => {
        await http()
          .post('/api/auth/register')
          .send(newCredentials({ username }))
          .expect(400);
      },
    );

    it('reserved usernames cannot be taken by renaming either', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ username: 'Morse_Team' })
        .expect(400);
    });

    it.each([
      ['right-to-left override', 'Anton\u202Etxt.exe'],
      ['zero-width space', 'Ad\u200Bmin'],
      ['bidi isolate', 'a\u2066b'],
      ['null byte', 'Anton\u0000'],
      ['terminal escape', '\u001B[2JAnton'],
    ])('display name with %s is refused', async (_name, displayName) => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName })
        .expect(400);
    });

    it('bio with invisible characters is refused', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ bio: 'hello\u200Bworld' })
        .expect(400);
    });

    it('HTML is stored as plain text, not interpreted', async () => {
      const { cookie } = await registerUser(app);
      const html = '<img src=x onerror=alert(1)>';
      const res = await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName: html })
        .expect(200);
      expect(res.body.profile.displayName).toBe(html);
      expect(res.headers['content-type']).toMatch(/^application\/json/);
      expect(res.headers['x-content-type-options']).toBe('nosniff');
    });
  });

  describe('privacy is enforced', () => {
    async function hiddenUser() {
      const hidden = await registerUser(app, {
        username: `hid${Date.now().toString(36)}`,
      });
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', hidden.cookie)
        .send({ discoverable: false })
        .expect(200);
      return hidden;
    }

    it('a hidden user is not in search results', async () => {
      const hidden = await hiddenUser();
      const viewer = await registerUser(app);
      const res = await http()
        .get('/api/users/search')
        .query({ q: hidden.credentials.username })
        .set('Cookie', viewer.cookie)
        .expect(200);
      expect(res.body.users).toEqual([]);
    });

    it('a hidden profile answers exactly like a missing one', async () => {
      const hidden = await hiddenUser();
      const viewer = await registerUser(app);
      const hiddenRes = await http()
        .get(`/api/users/${hidden.credentials.username}`)
        .set('Cookie', viewer.cookie)
        .expect(404);
      const missingRes = await http()
        .get('/api/users/does_not_exist_42')
        .set('Cookie', viewer.cookie)
        .expect(404);
      expect(hiddenRes.body).toEqual(missingRes.body);
    });

    it('hidden users still see their own profile', async () => {
      const hidden = await hiddenUser();
      await http()
        .get(`/api/users/${hidden.credentials.username}`)
        .set('Cookie', hidden.cookie)
        .expect(200);
    });

    it('users cannot change anyone else: /users/me always means the session user', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', alice.cookie)
        .send({ displayName: 'Alice' })
        .expect(200);
      const bobProfile = await prisma.user.findUniqueOrThrow({
        where: { id: bob.user.id },
      });
      expect(bobProfile.displayName).toBeNull();
    });
  });

  describe('search cannot be abused', () => {
    it.each([
      ['too short (no letter-by-letter listing)', 'ab'],
      ['empty', ''],
      ['SQL', "a' OR '1'='1"],
      ['LIKE wildcard %', 'abc%'],
      ['too long', 'a'.repeat(33)],
    ])('refuses a query that is %s', async (_name, q) => {
      const { cookie } = await registerUser(app);
      await http()
        .get('/api/users/search')
        .query({ q })
        .set('Cookie', cookie)
        .expect(400);
    });

    it('refuses an array in place of the query', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .get('/api/users/search?q=abc&q=def')
        .set('Cookie', cookie)
        .expect(400);
    });

    it('"_" matches only an underscore, not any character', async () => {
      const tag = Date.now().toString(36);
      await registerUser(app, { username: `w${tag}x1` });
      await registerUser(app, { username: `w${tag}_1` });
      const { cookie } = await registerUser(app);
      const res = await http()
        .get('/api/users/search')
        .query({ q: `w${tag}_` })
        .set('Cookie', cookie)
        .expect(200);
      expect(
        res.body.users.map((u: { username: string }) => u.username),
      ).toEqual([`w${tag}_1`]);
    });

    it('never returns emails', async () => {
      const target = await registerUser(app, {
        username: `em${Date.now().toString(36)}`,
      });
      const { cookie } = await registerUser(app);
      const res = await http()
        .get('/api/users/search')
        .query({ q: target.credentials.username })
        .set('Cookie', cookie)
        .expect(200);
      expect(res.body.users).toHaveLength(1);
      expect(JSON.stringify(res.body)).not.toMatch(/@morse\.test|email/);
    });
  });

  describe('password change', () => {
    it('needs the current password, signs out other devices, keeps this one', async () => {
      const { credentials, cookie } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );

      const res = await http()
        .post('/api/auth/password')
        .set('Cookie', cookie)
        .send({
          currentPassword: credentials.password,
          newPassword: 'a brand new password',
        })
        .expect(204);

      // This browser got a new session id (rotation) and stays signed in with it.
      const rotated = sessionCookie(res);
      expect(rotated).not.toBe(cookie);
      await http().get('/api/auth/me').set('Cookie', rotated).expect(200);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      await http().get('/api/auth/me').set('Cookie', other).expect(401);

      await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(401);
      await http()
        .post('/api/auth/login')
        .send({ email: credentials.email, password: 'a brand new password' })
        .expect(200);
    });

    it('a wrong current password changes nothing', async () => {
      const { credentials, cookie } = await registerUser(app);
      await http()
        .post('/api/auth/password')
        .set('Cookie', cookie)
        .send({
          currentPassword: 'not my password',
          newPassword: 'whatever123',
        })
        .expect(403);
      await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(200);
    });

    it('a stolen session cannot guess the password: wrong guesses lock the account', async () => {
      const { credentials, cookie } = await registerUser(app);
      for (let i = 0; i < 3; i++) {
        await http()
          .post('/api/auth/password')
          .set('Cookie', cookie)
          .send({
            currentPassword: `guess-${i}-xx`,
            newPassword: 'whatever123',
          })
          .expect(403);
      }
      await http()
        .post('/api/auth/password')
        .set('Cookie', cookie)
        .send({
          currentPassword: credentials.password,
          newPassword: 'whatever123',
        })
        .expect(429);
    });

    it('the new password follows the same rules as at registration', async () => {
      const { credentials, cookie } = await registerUser(app);
      for (const newPassword of ['short', 'x'.repeat(129)]) {
        await http()
          .post('/api/auth/password')
          .set('Cookie', cookie)
          .send({ currentPassword: credentials.password, newPassword })
          .expect(400);
      }
    });
  });

  describe('account deletion', () => {
    it('needs the password, deletes everything and clears the cookie', async () => {
      const { credentials, cookie, user } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );

      const res = await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .send({ password: credentials.password })
        .expect(204);
      expect((res.headers['set-cookie'] as unknown as string[]).join()).toMatch(
        /__Host-sid=;.*Max-Age=0/,
      );

      expect(await prisma.user.count({ where: { id: user.id } })).toBe(0);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(
        0,
      );
      await http().get('/api/auth/me').set('Cookie', other).expect(401);
      await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(401);
    });

    it('a wrong password deletes nothing', async () => {
      const { cookie, user } = await registerUser(app);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .send({ password: 'not my password' })
        .expect(403);
      expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
    });

    it('a deleted username and email can be registered again', async () => {
      const { credentials, cookie } = await registerUser(app);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .send({ password: credentials.password })
        .expect(204);
      await http().post('/api/auth/register').send(credentials).expect(201);
    });

    it('is refused when posted from another site', async () => {
      const { credentials, cookie, user } = await registerUser(app);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .set('Origin', 'https://evil.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .send({ password: credentials.password })
        .expect(403);
      expect(await prisma.user.count({ where: { id: user.id } })).toBe(1);
    });
  });
});
