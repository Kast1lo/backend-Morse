import { createHash } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import {
  loginBody,
  newCredentials,
  PASSWORD,
  registerUser,
  sessionCookie,
} from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

const FRONTEND = 'http://localhost:4400';
const sha256 = (s: string) =>
  createHash('sha256').update(s).digest('base64url');

describe('Auth security (e2e)', () => {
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

  describe('secure by default', () => {
    it.each([
      ['GET', '/api/auth/me'],
      ['GET', '/api/auth/sessions'],
      ['POST', '/api/auth/logout'],
      ['POST', '/api/auth/logout-all'],
      ['DELETE', `/api/auth/sessions/${'a'.repeat(43)}`],
    ])('%s %s needs a session', async (method, path) => {
      await http()[method.toLowerCase() as 'get'](path).expect(401);
    });

    it('rejects forged, malformed and foreign cookies', async () => {
      for (const cookie of [
        '__Host-sid=forged-token',
        `__Host-sid=${'A'.repeat(43)}`,
        '__Host-sid=',
        'sid=whatever',
        '__Host-sid=../../etc/passwd',
        `__Host-sid=${"' OR '1'='1"}`,
      ]) {
        await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      }
    });

    it('does not accept the session token as a bearer token', async () => {
      const { cookie } = await registerUser(app);
      const token = cookie.split('=')[1];
      await http()
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`)
        .expect(401);
    });

    it('public routes stay public', async () => {
      await http().get('/api/health/live').expect(200);
    });
  });

  describe('session cookie', () => {
    it('is HttpOnly, Secure, SameSite and host-only (__Host- prefix)', async () => {
      const res = await http()
        .post('/api/auth/register')
        .send(newCredentials())
        .expect(201);
      const cookie = (res.headers['set-cookie'] as unknown as string[])[0];
      expect(cookie).toMatch(/^__Host-sid=[A-Za-z0-9_-]{43};/);
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toMatch(/SameSite=(Lax|Strict)/);
      expect(cookie).toContain('Path=/');
      expect(cookie).not.toMatch(/Domain=/i);
    });

    it('the database holds only the SHA-256 of the token, never the token', async () => {
      const { user, cookie } = await registerUser(app);
      const token = cookie.split('=')[1];
      const sessions = await prisma.session.findMany({
        where: { userId: user.id },
      });
      expect(sessions.map((s) => s.id)).toEqual([sha256(token)]);
      expect(JSON.stringify(sessions)).not.toContain(token);
    });

    it('a session id (hash) from the database cannot be used as a cookie', async () => {
      const { user } = await registerUser(app);
      const [session] = await prisma.session.findMany({
        where: { userId: user.id },
      });
      await http()
        .get('/api/auth/me')
        .set('Cookie', `__Host-sid=${session.id}`)
        .expect(401);
    });

    it('signing in again from the same browser replaces its old session (fixation)', async () => {
      const { credentials, cookie } = await registerUser(app);
      await http()
        .post('/api/auth/login')
        .set('Cookie', cookie)
        .send(loginBody(credentials))
        .expect(200);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
    });

    it('an expired session is refused and deleted', async () => {
      const { user, cookie } = await registerUser(app);
      await prisma.session.updateMany({
        where: { userId: user.id },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
      expect(await prisma.session.count({ where: { userId: user.id } })).toBe(
        0,
      );
    });

    it('an idle session is refused', async () => {
      const { user, cookie } = await registerUser(app);
      await prisma.session.updateMany({
        where: { userId: user.id },
        data: { lastActiveAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) },
      });
      await http().get('/api/auth/me').set('Cookie', cookie).expect(401);
    });
  });

  describe('passwords', () => {
    it('are stored as scrypt hashes, never in plain text', async () => {
      const { user, credentials } = await registerUser(app);
      const row = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
      });
      expect(row.passwordHash).toMatch(/^\$scrypt\$/);
      expect(row.passwordHash).not.toContain(credentials.password);
    });

    it('the same password gets a different hash (salted)', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const [ha, hb] = await Promise.all(
        [a, b].map((x) =>
          prisma.user.findUniqueOrThrow({ where: { id: x.user.id } }),
        ),
      );
      expect(ha.passwordHash).not.toBe(hb.passwordHash);
    });

    it('never appear in any response', async () => {
      const { credentials, cookie } = await registerUser(app);
      const responses = [
        await http().post('/api/auth/login').send(loginBody(credentials)),
        await http().get('/api/auth/me').set('Cookie', cookie),
        await http().get('/api/auth/sessions').set('Cookie', cookie),
      ];
      for (const res of responses) {
        const body = JSON.stringify(res.body);
        expect(body).not.toMatch(/passwordHash|password_hash|\$scrypt\$/);
        expect(body).not.toContain(credentials.password);
      }
    });
  });

  describe('credential guessing', () => {
    it('unknown email and wrong password get the same answer', async () => {
      const { credentials } = await registerUser(app);
      const unknown = await http()
        .post('/api/auth/login')
        .send({ email: newCredentials().email, password: PASSWORD })
        .expect(401);
      const wrong = await http()
        .post('/api/auth/login')
        .send({ email: credentials.email, password: 'wrong password!' })
        .expect(401);
      expect(unknown.body).toEqual(wrong.body);
      expect(unknown.body.message).toBe('Invalid email or password');
    });

    it('locks an account after repeated failures, even for the right password', async () => {
      const { credentials } = await registerUser(app);
      for (let i = 0; i < 3; i++) {
        await http()
          .post('/api/auth/login')
          .send({ email: credentials.email, password: `wrong-${i}-password` })
          .expect(401);
      }
      const res = await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(429);
      expect(res.body.message).toMatch(/Too many failed sign-in attempts/);
    });

    it('the lock counts the email case-insensitively', async () => {
      const { credentials } = await registerUser(app);
      for (const email of [
        credentials.email,
        credentials.email.toUpperCase(),
        ` ${credentials.email}`,
      ]) {
        await http()
          .post('/api/auth/login')
          .send({ email: email.trim(), password: 'wrong password!' });
      }
      await http()
        .post('/api/auth/login')
        .send(loginBody(credentials))
        .expect(429);
    });

    it('locks unknown emails the same way, so a lock reveals nothing', async () => {
      const email = newCredentials().email;
      for (let i = 0; i < 3; i++) {
        await http()
          .post('/api/auth/login')
          .send({ email, password: 'wrong password!' })
          .expect(401);
      }
      await http()
        .post('/api/auth/login')
        .send({ email, password: PASSWORD })
        .expect(429);
    });

    it('a successful login resets the failure count', async () => {
      const { credentials } = await registerUser(app);
      for (let round = 0; round < 2; round++) {
        for (let i = 0; i < 2; i++) {
          await http()
            .post('/api/auth/login')
            .send({ email: credentials.email, password: 'wrong password!' })
            .expect(401);
        }
        await http()
          .post('/api/auth/login')
          .send(loginBody(credentials))
          .expect(200);
      }
    });

    it('failure counters in Redis do not contain the email', async () => {
      const email = newCredentials().email;
      await http()
        .post('/api/auth/login')
        .send({ email, password: 'wrong password!' });
      const { Redis } = await import('ioredis');
      const redis = new Redis(process.env.REDIS_URL!);
      const keys = await redis.keys('*');
      redis.disconnect();
      expect(keys.length).toBeGreaterThan(0);
      expect(keys.join()).not.toContain(email);
    });
  });

  describe('mass assignment', () => {
    it.each([
      ['id', '00000000-0000-0000-0000-000000000000'],
      ['passwordHash', '$scrypt$fake'],
      ['role', 'admin'],
      ['createdAt', '2000-01-01T00:00:00Z'],
    ])('register refuses the extra field %s', async (field, value) => {
      await http()
        .post('/api/auth/register')
        .send({ ...newCredentials(), [field]: value })
        .expect(400);
    });
  });

  describe('sessions of other users', () => {
    it('cannot be listed or revoked; the answer equals an unknown id', async () => {
      const alice = await registerUser(app);
      const bob = await registerUser(app);
      const [bobSession] = await prisma.session.findMany({
        where: { userId: bob.user.id },
      });

      const list = await http()
        .get('/api/auth/sessions')
        .set('Cookie', alice.cookie)
        .expect(200);
      expect(list.body.sessions.map((s: { id: string }) => s.id)).not.toContain(
        bobSession.id,
      );

      const foreign = await http()
        .delete(`/api/auth/sessions/${bobSession.id}`)
        .set('Cookie', alice.cookie)
        .expect(404);
      const unknown = await http()
        .delete(`/api/auth/sessions/${'0'.repeat(43)}`)
        .set('Cookie', alice.cookie)
        .expect(404);
      expect(foreign.body).toEqual(unknown.body);
      await http().get('/api/auth/me').set('Cookie', bob.cookie).expect(200);
    });

    it('malformed session ids are refused without touching the database', async () => {
      const { cookie } = await registerUser(app);
      for (const id of [
        '1',
        "1' OR '1'='1",
        '..%2F..%2Fetc',
        'A'.repeat(64),
        'A'.repeat(42) + '!',
      ]) {
        await http()
          .delete(`/api/auth/sessions/${id}`)
          .set('Cookie', cookie)
          .expect(404);
      }
    });
  });

  describe('cross-site requests (CSRF)', () => {
    it('refuses sign-in posted from another site', async () => {
      const { credentials } = await registerUser(app);
      await http()
        .post('/api/auth/login')
        .set('Origin', 'https://evil.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .send(loginBody(credentials))
        .expect(403);
    });

    it('refuses a state-changing request with the cookie from another site', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .post('/api/auth/logout-all')
        .set('Cookie', cookie)
        .set('Origin', 'https://evil.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(403);
      await http().get('/api/auth/me').set('Cookie', cookie).expect(200);
    });

    it('accepts the same requests from the Morse frontend', async () => {
      const credentials = newCredentials();
      const res = await http()
        .post('/api/auth/register')
        .set('Origin', FRONTEND)
        .set('Sec-Fetch-Site', 'same-site')
        .send(credentials)
        .expect(201);
      await http()
        .post('/api/auth/logout')
        .set('Cookie', sessionCookie(res))
        .set('Origin', FRONTEND)
        .set('Sec-Fetch-Site', 'same-site')
        .expect(204);
    });
  });
});
