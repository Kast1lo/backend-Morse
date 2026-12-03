import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { newCredentials, registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

describe('Profiles, privacy and search (e2e)', () => {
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

  describe('own profile', () => {
    it('GET /users/me returns profile, email and default privacy', async () => {
      const { cookie, credentials } = await registerUser(app);
      const res = await http()
        .get('/api/users/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(res.body.profile).toEqual({
        id: expect.any(String),
        username: credentials.username,
        email: credentials.email,
        displayName: null,
        bio: null,
        avatarUrl: null,
        createdAt: expect.any(String),
        privacy: {
          discoverable: true,
          showOnlineStatus: true,
          whoCanMessage: 'EVERYONE',
        },
      });
    });

    it('PATCH /users/me updates display name and bio, trimming them', async () => {
      const { cookie } = await registerUser(app);
      const res = await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName: '  Антон 🦊 ', bio: 'Line one\r\nLine two' })
        .expect(200);
      expect(res.body.profile.displayName).toBe('Антон 🦊');
      expect(res.body.profile.bio).toBe('Line one\nLine two');
    });

    it('empty string or null clears a field', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName: 'Anton', bio: 'Hi' })
        .expect(200);
      const res = await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName: '', bio: null })
        .expect(200);
      expect(res.body.profile.displayName).toBeNull();
      expect(res.body.profile.bio).toBeNull();
    });

    it('fields not sent stay as they are', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ displayName: 'Anton', bio: 'Hi' });
      const res = await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send({ bio: 'Changed' })
        .expect(200);
      expect(res.body.profile.displayName).toBe('Anton');
    });

    it('changes the username (lowercased) and refuses a taken one', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const fresh = newCredentials().username;
      const res = await http()
        .patch('/api/users/me')
        .set('Cookie', a.cookie)
        .send({ username: fresh.toUpperCase() })
        .expect(200);
      expect(res.body.profile.username).toBe(fresh);

      const taken = await http()
        .patch('/api/users/me')
        .set('Cookie', b.cookie)
        .send({ username: fresh })
        .expect(409);
      expect(taken.body.message).toBe('Username is already taken');
    });

    it.each([
      ['a too long display name', { displayName: 'x'.repeat(65) }],
      ['a too long bio', { bio: 'x'.repeat(281) }],
      ['a newline in the display name', { displayName: 'a\nb' }],
      ['a non-string display name', { displayName: 42 }],
      ['an invalid username', { username: 'no spaces' }],
    ])('refuses %s', async (_case, body) => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', cookie)
        .send(body)
        .expect(400);
    });
  });

  describe('privacy settings', () => {
    it('updates only the settings sent', async () => {
      const { cookie } = await registerUser(app);
      const res = await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', cookie)
        .send({ showOnlineStatus: false, whoCanMessage: 'NOBODY' })
        .expect(200);
      expect(res.body.profile.privacy).toEqual({
        discoverable: true,
        showOnlineStatus: false,
        whoCanMessage: 'NOBODY',
      });
    });

    it.each([
      { discoverable: 'yes' },
      { showOnlineStatus: 1 },
      { whoCanMessage: 'FRIENDS' },
      { whoCanMessage: 'everyone' },
    ])('refuses invalid value %j', async (body) => {
      const { cookie } = await registerUser(app);
      await http()
        .patch('/api/users/me/privacy')
        .set('Cookie', cookie)
        .send(body)
        .expect(400);
    });
  });

  describe('public profiles', () => {
    it('shows username, display name and bio, never email or settings', async () => {
      const viewer = await registerUser(app);
      const target = await registerUser(app);
      await http()
        .patch('/api/users/me')
        .set('Cookie', target.cookie)
        .send({ displayName: 'Target', bio: 'About me' });

      const res = await http()
        .get(`/api/users/${target.credentials.username.toUpperCase()}`)
        .set('Cookie', viewer.cookie)
        .expect(200);
      expect(res.body.profile).toEqual({
        id: target.user.id,
        username: target.credentials.username,
        displayName: 'Target',
        bio: 'About me',
        avatarUrl: null,
      });
      expect(JSON.stringify(res.body)).not.toContain(target.credentials.email);
    });

    it('unknown and malformed usernames answer 404', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .get('/api/users/nobody_here_123')
        .set('Cookie', cookie)
        .expect(404);
      await http()
        .get('/api/users/%3Cscript%3E')
        .set('Cookie', cookie)
        .expect(404);
    });
  });

  describe('search', () => {
    it('finds discoverable users by username prefix, case-insensitively', async () => {
      const { cookie } = await registerUser(app);
      const prefix = `zq${Date.now().toString(36)}`;
      for (const suffix of ['_a', '_b', '_c']) {
        await registerUser(app, { username: `${prefix}${suffix}` });
      }
      const res = await http()
        .get('/api/users/search')
        .query({ q: prefix.toUpperCase() })
        .set('Cookie', cookie)
        .expect(200);
      expect(
        res.body.users.map((u: { username: string }) => u.username),
      ).toEqual([`${prefix}_a`, `${prefix}_b`, `${prefix}_c`]);
      expect(Object.keys(res.body.users[0]).sort()).toEqual([
        'avatarUrl',
        'bio',
        'displayName',
        'id',
        'username',
      ]);
    });

    it('returns at most 20 users', async () => {
      const { cookie } = await registerUser(app);
      const prefix = `zl${Date.now().toString(36)}`;
      for (let i = 0; i < 22; i++) {
        await registerUser(app, { username: `${prefix}_${i}` });
      }
      const res = await http()
        .get('/api/users/search')
        .query({ q: prefix })
        .set('Cookie', cookie)
        .expect(200);
      expect(res.body.users).toHaveLength(20);
    });

    it('needs a signed-in user', async () => {
      await http().get('/api/users/search').query({ q: 'abc' }).expect(401);
    });
  });
});
