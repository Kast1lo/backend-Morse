import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { StorageService } from '../src/core/storage/storage.service';
import { avatarKey } from '../src/modules/users/avatar/avatar.service';
import { loginBody, registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

const MAX_BYTES = 100_000;
const AVATAR_URL = /^\/api\/avatars\/[A-Za-z0-9_-]{22}$/;

const image = (format: 'jpeg' | 'png' = 'jpeg', color = '#3366ff') =>
  sharp({ create: { width: 640, height: 480, channels: 3, background: color } })
    .toFormat(format)
    .toBuffer();

/** Binary response body as a Buffer. */
const binary = (
  res: request.Response,
  cb: (e: Error | null, b: Buffer) => void,
) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('Avatars (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let storage: StorageService;
  const http = () => request(app.getHttpServer());

  const upload = (
    cookie: string,
    file: Buffer,
    filename = 'me.jpg',
    contentType = 'image/jpeg',
  ) =>
    http()
      .put('/api/users/me/avatar')
      .set('Cookie', cookie)
      .attach('avatar', file, { filename, contentType });

  const download = (cookie: string, url: string) =>
    http().get(url).set('Cookie', cookie).buffer(true).parse(binary);

  const idOf = (url: string) => url.split('/').pop()!;

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({ env: { AVATAR_MAX_BYTES: String(MAX_BYTES) } });
    storage = app.get(StorageService);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('upload and view', () => {
    it('stores the avatar and serves it as a 512x512 WebP', async () => {
      const { cookie } = await registerUser(app);
      const res = await upload(cookie, await image()).expect(200);
      const url: string = res.body.profile.avatarUrl;
      expect(url).toMatch(AVATAR_URL);

      const file = await download(cookie, url).expect(200);
      expect(file.headers['content-type']).toBe('image/webp');
      expect(file.headers['cache-control']).toBe(
        'private, max-age=31536000, immutable',
      );
      expect(file.headers['cross-origin-resource-policy']).toBe('same-site');
      expect(file.headers['x-content-type-options']).toBe('nosniff');
      const meta = await sharp(file.body as Buffer).metadata();
      expect([meta.format, meta.width, meta.height]).toEqual([
        'webp',
        512,
        512,
      ]);
    });

    it('other users see it in the profile and in search', async () => {
      const owner = await registerUser(app, {
        username: `av${Date.now().toString(36)}`,
      });
      const viewer = await registerUser(app);
      const url = (
        await upload(
          owner.cookie,
          await image('png'),
          'a.png',
          'image/png',
        ).expect(200)
      ).body.profile.avatarUrl;

      const profile = await http()
        .get(`/api/users/${owner.credentials.username}`)
        .set('Cookie', viewer.cookie)
        .expect(200);
      expect(profile.body.profile.avatarUrl).toBe(url);

      const search = await http()
        .get('/api/users/search')
        .query({ q: owner.credentials.username })
        .set('Cookie', viewer.cookie)
        .expect(200);
      expect(search.body.users[0].avatarUrl).toBe(url);

      await download(viewer.cookie, url).expect(200);
    });

    it('a new upload gets a new URL; the old file is deleted', async () => {
      const { cookie } = await registerUser(app);
      const first = (await upload(cookie, await image()).expect(200)).body
        .profile.avatarUrl;
      const second = (
        await upload(cookie, await image('jpeg', '#ff0000')).expect(200)
      ).body.profile.avatarUrl;
      expect(second).not.toBe(first);
      await download(cookie, first).expect(404);
      await download(cookie, second).expect(200);
      expect(await storage.get(avatarKey(idOf(first)))).toBeNull();
    });

    it('DELETE removes the avatar and its file', async () => {
      const { cookie } = await registerUser(app);
      const url = (await upload(cookie, await image()).expect(200)).body.profile
        .avatarUrl;
      const res = await http()
        .delete('/api/users/me/avatar')
        .set('Cookie', cookie)
        .expect(200);
      expect(res.body.profile.avatarUrl).toBeNull();
      await download(cookie, url).expect(404);
      expect(await storage.get(avatarKey(idOf(url)))).toBeNull();
    });

    it('DELETE without an avatar is fine', async () => {
      const { cookie } = await registerUser(app);
      await http()
        .delete('/api/users/me/avatar')
        .set('Cookie', cookie)
        .expect(200);
    });

    it('deleting the account deletes the avatar file', async () => {
      const { cookie, credentials } = await registerUser(app);
      const url = (await upload(cookie, await image()).expect(200)).body.profile
        .avatarUrl;
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .send({ password: loginBody(credentials).password })
        .expect(204);
      expect(await storage.get(avatarKey(idOf(url)))).toBeNull();
    });
  });

  describe('security', () => {
    it.each([
      ['put', '/api/users/me/avatar'],
      ['delete', '/api/users/me/avatar'],
      ['get', '/api/avatars/AbCdEfGhIjKlMnOpQrStUv'],
    ] as const)('%s %s needs a session', async (method, path) => {
      await http()[method](path).expect(401);
    });

    it('location and other EXIF metadata never reach other users', async () => {
      const { cookie } = await registerUser(app);
      const photo = await sharp(await image())
        .withMetadata({
          exif: {
            IFD0: { Artist: 'secret-artist' },
            IFD3: { GPSLatitude: '55/1 45/1 0/1', GPSLatitudeRef: 'N' },
          },
        })
        .jpeg()
        .toBuffer();
      const url = (await upload(cookie, photo).expect(200)).body.profile
        .avatarUrl;
      const file = await download(cookie, url).expect(200);
      expect(
        (await sharp(file.body as Buffer).metadata()).exif,
      ).toBeUndefined();
      expect((file.body as Buffer).includes('secret-artist')).toBe(false);
    });

    it.each([
      [
        'SVG with a script',
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        ),
        'x.svg',
        'image/svg+xml',
      ],
      [
        'HTML named .jpg',
        Buffer.from('<html><script>alert(1)</script></html>'),
        'x.jpg',
        'image/jpeg',
      ],
      ['an empty file', Buffer.alloc(0), 'x.png', 'image/png'],
    ])('refuses %s', async (_name, file, filename, contentType) => {
      const { cookie } = await registerUser(app);
      const res = await upload(cookie, file, filename, contentType).expect(400);
      expect(res.body.message).toMatch(/Unsupported image/);
      const me = await http().get('/api/users/me').set('Cookie', cookie);
      expect(me.body.profile.avatarUrl).toBeNull();
    });

    it('the declared type is ignored: a real image sent as text/html is served as WebP', async () => {
      const { cookie } = await registerUser(app);
      const url = (
        await upload(cookie, await image(), 'x.html', 'text/html').expect(200)
      ).body.profile.avatarUrl;
      const file = await download(cookie, url).expect(200);
      expect(file.headers['content-type']).toBe('image/webp');
      expect(file.headers['content-security-policy']).toContain('sandbox');
    });

    it('files over AVATAR_MAX_BYTES are cut off with 413', async () => {
      const { cookie } = await registerUser(app);
      await upload(cookie, Buffer.alloc(MAX_BYTES + 1, 0xff)).expect(413);
    });

    it('only one file, in the "avatar" field', async () => {
      const { cookie } = await registerUser(app);
      const file = await image();
      await http()
        .put('/api/users/me/avatar')
        .set('Cookie', cookie)
        .attach('photo', file, 'a.jpg')
        .expect(400);
      const twoFiles = await http()
        .put('/api/users/me/avatar')
        .set('Cookie', cookie)
        .attach('avatar', file, 'a.jpg')
        .attach('avatar', file, 'b.jpg');
      expect(twoFiles.status).toBe(400);
      await http()
        .put('/api/users/me/avatar')
        .set('Cookie', cookie)
        .send({ avatar: 'data:image/png;base64,AAAA' })
        .expect(400);
    });

    it('is refused when posted from another site', async () => {
      const { cookie } = await registerUser(app);
      await upload(cookie, await image())
        .set('Origin', 'https://evil.example')
        .set('Sec-Fetch-Site', 'cross-site')
        .expect(403);
    });

    it.each([
      '..%2F..%2Fetc%2Fpasswd',
      'not-an-id',
      'AbCdEfGhIjKlMnOpQrStUv',
      '%00',
    ])('unknown or malformed avatar id %s answers 404', async (id) => {
      const { cookie } = await registerUser(app);
      await http().get(`/api/avatars/${id}`).set('Cookie', cookie).expect(404);
    });

    it('avatar URLs do not reveal the user id or username', async () => {
      const { cookie, user, credentials } = await registerUser(app);
      const url: string = (await upload(cookie, await image()).expect(200)).body
        .profile.avatarUrl;
      expect(url).not.toContain(user.id);
      expect(url).not.toContain(credentials.username);
    });
  });
});
