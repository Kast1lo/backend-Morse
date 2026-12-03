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

describe('Auth flows (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  const http = () => request(app.getHttpServer());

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

  describe('register', () => {
    it('creates the account, signs in and returns the public user', async () => {
      const credentials = newCredentials();
      const res = await http()
        .post('/api/auth/register')
        .send(credentials)
        .expect(201);

      expect(res.body.user).toEqual({
        id: expect.any(String),
        email: credentials.email,
        username: credentials.username,
        createdAt: expect.any(String),
      });
      const cookie = sessionCookie(res);
      const me = await http()
        .get('/api/auth/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(me.body.user.id).toBe(res.body.user.id);
    });

    it('stores email and username lowercased', async () => {
      const credentials = newCredentials();
      const res = await http()
        .post('/api/auth/register')
        .send({
          ...credentials,
          email: credentials.email.toUpperCase(),
          username: credentials.username.toUpperCase(),
        })
        .expect(201);
      expect(res.body.user.email).toBe(credentials.email);
      expect(res.body.user.username).toBe(credentials.username);
    });

    it('refuses a taken email, case-insensitively, without saying which field clashed', async () => {
      const { credentials } = await registerUser(app);
      const res = await http()
        .post('/api/auth/register')
        .send(newCredentials({ email: credentials.email.toUpperCase() }))
        .expect(409);
      expect(res.body.message).toBe('Email or username is already taken');
    });

    it('refuses a taken username, case-insensitively', async () => {
      const { credentials } = await registerUser(app);
      await http()
        .post('/api/auth/register')
        .send(newCredentials({ username: credentials.username.toUpperCase() }))
        .expect(409);
    });

    it.each([
      ['an invalid email', { email: 'not-an-email' }],
      ['a too long email', { email: `${'a'.repeat(250)}@x.io` }],
      ['a short username', { username: 'ab' }],
      ['a long username', { username: 'a'.repeat(33) }],
      ['a username with spaces', { username: 'anton k' }],
      ['a username with cyrillic', { username: 'антон' }],
      ['a username with SQL', { username: "a'; DROP TABLE users;--" }],
      ['a short password', { password: 'short' }],
      ['a password over 128 characters', { password: 'x'.repeat(129) }],
      ['a non-string password', { password: 12345678 }],
    ])('refuses %s', async (_case, override) => {
      await http()
        .post('/api/auth/register')
        .send({ ...newCredentials(), ...override })
        .expect(400);
    });
  });

  describe('login', () => {
    it('signs in with the right password, email case-insensitive', async () => {
      const { credentials, user } = await registerUser(app);
      const res = await http()
        .post('/api/auth/login')
        .send({
          email: credentials.email.toUpperCase(),
          password: credentials.password,
        })
        .expect(200);
      expect(res.body.user.id).toBe(user.id);
      await http()
        .get('/api/auth/me')
        .set('Cookie', sessionCookie(res))
        .expect(200);
    });

    it('each login is a separate session', async () => {
      const { credentials, cookie } = await registerUser(app);
      const second = await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(200);
      expect(sessionCookie(second)).not.toBe(cookie);

      const list = await http()
        .get('/api/auth/sessions')
        .set('Cookie', cookie)
        .expect(200);
      expect(list.body.sessions).toHaveLength(2);
    });
  });

  describe('sessions', () => {
    it('lists own sessions with device info and marks the current one', async () => {
      const registered = await http()
        .post('/api/auth/register')
        .set('User-Agent', 'MorseTest/1.0')
        .send(newCredentials())
        .expect(201);
      const res = await http()
        .get('/api/auth/sessions')
        .set('Cookie', sessionCookie(registered))
        .expect(200);
      expect(res.body.sessions).toEqual([
        {
          id: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
          current: true,
          createdAt: expect.any(String),
          lastActiveAt: expect.any(String),
          expiresAt: expect.any(String),
          ip: expect.any(String),
          userAgent: 'MorseTest/1.0',
        },
      ]);
    });

    it('signs out another device', async () => {
      const { credentials, cookie } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );

      const list = await http().get('/api/auth/sessions').set('Cookie', cookie);
      const otherId = list.body.sessions.find(
        (s: { current: boolean }) => !s.current,
      ).id;

      await http()
        .delete(`/api/auth/sessions/${otherId}`)
        .set('Cookie', cookie)
        .expect(204);
      await http().get('/api/auth/me').set('Cookie', other).expect(401);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(200);
    });

    it('logout ends this session only and clears the cookie', async () => {
      const { credentials, cookie } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );

      const res = await http()
        .post('/api/auth/logout')
        .set('Cookie', cookie)
        .expect(204);
      expect(res.headers['set-cookie']?.[0]).toMatch(
        /^__Host-sid=;.*Max-Age=0/,
      );
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      await http().get('/api/auth/me').set('Cookie', other).expect(200);
    });

    it('logout-all ends every session', async () => {
      const { credentials, cookie } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );

      await http()
        .post('/api/auth/logout-all')
        .set('Cookie', cookie)
        .expect(204);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      await http().get('/api/auth/me').set('Cookie', other).expect(401);
    });

    it('a deleted user is signed out on the next request', async () => {
      const { user, cookie } = await registerUser(app);
      await prisma.user.delete({ where: { id: user.id } });
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(
        0,
      );
    });
  });
});
