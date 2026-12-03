import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { StorageService } from '../src/core/storage/storage.service';
import { MaterialsService } from '../src/modules/materials/materials.service';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';
import { ask, connectLive, listen, next, openDirect } from './utils/live';
import {
  eventually,
  storageOf,
  tusCreate,
  tusHead,
  tusPatch,
  upload,
  uploadId,
  waitReady,
} from './utils/materials';
import { roomsApi, setPro, type TestUser, users } from './utils/rooms';

const MB = 1024 * 1024;

/** B7: the library of a conversation. Quotas are tiny here (2 MB Free, 4 MB Pro). */
describe('Materials (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let rooms: ReturnType<typeof roomsApi>;
  let url: string;
  let site: Server;
  let siteUrl: string;
  const siteHits: string[] = [];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({
      env: {
        STORAGE_QUOTA_FREE_MB: '2',
        STORAGE_QUOTA_PRO_MB: '4',
        LINK_PREVIEW_ALLOW_LOOPBACK: 'true',
      },
      throttle: { ttl: 60_000, limit: 100_000 },
    });
    rooms = roomsApi(app);
    url = await listen(app);
    site = await startSite();
    siteUrl = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await app.close();
    site.close();
    await prisma.$disconnect();
  });

  /** A small web site for link previews. */
  async function startSite(): Promise<Server> {
    const png = await sharp({
      create: { width: 1200, height: 630, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer();
    const server = createServer((req, res) => {
      siteHits.push(req.url ?? '');
      switch (req.url) {
        case '/page':
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(`<!doctype html><html><head>
            <title>Fallback title</title>
            <meta property="og:title" content="Морзе &amp; телетайп">
            <meta property="og:description" content="Как работает посимвольная передача">
            <meta property="og:site_name" content="Example">
            <meta property="og:image" content="/cover.png">
            </head><body><meta property="og:title" content="not this"></body></html>`);
          return;
        case '/cp1251':
          res.setHeader('Content-Type', 'text/html; charset=windows-1251');
          res.end(
            Buffer.from([
              ...Buffer.from('<html><head><title>'),
              0xcf,
              0xf0,
              0xe8,
              0xe2,
              0xe5,
              0xf2, // "Привет" in windows-1251
              ...Buffer.from('</title></head></html>'),
            ]),
          );
          return;
        case '/tricky':
          res.setHeader('Content-Type', 'text/html');
          res.end(
            '<title>Safe\u202Egpj.exe\u0000 title\nline</title><meta name="description" content="' +
              'x'.repeat(5000) +
              '">',
          );
          return;
        case '/cover.png':
          res.setHeader('Content-Type', 'image/png');
          res.end(png);
          return;
        case '/bomb':
          res.setHeader('Content-Type', 'text/html');
          res.setHeader('Content-Encoding', 'gzip');
          res.end(gzipSync(Buffer.alloc(50 * MB, 0x20)));
          return;
        case '/to-private':
          res.statusCode = 302;
          res.setHeader('Location', 'http://10.0.0.1/admin');
          res.end();
          return;
        case '/zip':
          res.setHeader('Content-Type', 'application/zip');
          res.end(Buffer.alloc(100));
          return;
        default:
          res.statusCode = 404;
          res.end();
      }
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    return server;
  }

  async function direct(): Promise<{ a: TestUser; b: TestUser; conv: string }> {
    const [a, b] = await users(app, 2);
    const conv = await openDirect(app, a.cookie, b.credentials.username);
    return { a, b, conv };
  }

  const list = async (u: TestUser, conv: string, query = '') =>
    (
      await http()
        .get(`/api/conversations/${conv}/materials${query}`)
        .set('Cookie', u.cookie)
        .expect(200)
    ).body;

  const addLink = (u: TestUser, conv: string, link: string) =>
    http()
      .post(`/api/conversations/${conv}/materials/links`)
      .set('Cookie', u.cookie)
      .send({ url: link });

  describe('files', () => {
    it('upload → library → download: the same bytes, always as an attachment', async () => {
      const { a, b, conv } = await direct();
      const body = Buffer.from('hello, morse\n'.repeat(100));
      const id = await upload(app, a.cookie, conv, 'notes.txt', body);
      const material = await waitReady(app, b.cookie, id);
      expect(material).toMatchObject({
        id,
        conversationId: conv,
        kind: 'FILE',
        status: 'READY',
        author: { id: a.user.id },
        file: {
          name: 'notes.txt',
          size: body.length,
          isImage: false,
          url: `/api/materials/${id}/file`,
        },
        link: null,
        preview: null,
        canDelete: false,
      });

      const res = await http()
        .get(`/api/materials/${id}/file`)
        .set('Cookie', b.cookie)
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(Buffer.compare(res.body as Buffer, body)).toBe(0);
      expect(res.headers['content-type']).toBe('application/octet-stream');
      expect(res.headers['content-disposition']).toBe(
        `attachment; filename="notes.txt"; filename*=UTF-8''notes.txt`,
      );
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['content-security-policy']).toContain('sandbox');
    });

    it('an interrupted upload resumes where it stopped', async () => {
      const { a, conv } = await direct();
      const body = Buffer.alloc(600 * 1024, 7);
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'big.bin' },
        body.length,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await tusPatch(app, a.cookie, id, 0, body.subarray(0, 250 * 1024)).expect(
        204,
      );

      // The client lost the connection: it asks where to continue.
      const head = await tusHead(app, a.cookie, id).expect(200);
      expect(head.headers['upload-offset']).toBe(String(250 * 1024));
      // Not visible to the other person while uploading.
      await tusPatch(
        app,
        a.cookie,
        id,
        250 * 1024,
        body.subarray(250 * 1024),
      ).expect(204);
      const material = await waitReady(app, a.cookie, id);
      expect(material.file.size).toBe(body.length);
    });

    it('a resumed chunk at the wrong offset is refused', async () => {
      const { a, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        100,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await tusPatch(app, a.cookie, id, 0, Buffer.alloc(40)).expect(204);
      await tusPatch(app, a.cookie, id, 10, Buffer.alloc(40)).expect(409);
    });

    it('byte ranges: resume a download, seek in a video', async () => {
      const { a, conv } = await direct();
      const body = Buffer.from(Array.from({ length: 1000 }, (_, i) => i % 256));
      const id = await upload(app, a.cookie, conv, 'data.bin', body);
      await waitReady(app, a.cookie, id);
      const part = await http()
        .get(`/api/materials/${id}/file`)
        .set('Cookie', a.cookie)
        .set('Range', 'bytes=100-199')
        .buffer(true)
        .parse((r, cb) => {
          const chunks: Buffer[] = [];
          r.on('data', (c: Buffer) => chunks.push(c));
          r.on('end', () => cb(null, Buffer.concat(chunks)));
        })
        .expect(206);
      expect(part.headers['content-range']).toBe('bytes 100-199/1000');
      expect(Buffer.compare(part.body as Buffer, body.subarray(100, 200))).toBe(
        0,
      );

      await http()
        .get(`/api/materials/${id}/file`)
        .set('Cookie', a.cookie)
        .set('Range', 'bytes=5000-')
        .expect(416)
        .expect('Content-Range', 'bytes */1000');
      // Several ranges or junk: the whole file.
      await http()
        .get(`/api/materials/${id}/file`)
        .set('Cookie', a.cookie)
        .set('Range', 'bytes=0-1,5-6')
        .expect(200);
    });

    it('images get previews made by us; the original keeps its bytes, previews lose metadata', async () => {
      const { a, b, conv } = await direct();
      const jpeg = await sharp({
        create: {
          width: 3000,
          height: 2000,
          channels: 3,
          background: '#aa3322',
        },
      })
        .jpeg()
        .withExif({ IFD0: { Copyright: 'secret-location-data' } })
        .toBuffer();
      const id = await upload(app, a.cookie, conv, 'photo.jpg', jpeg);
      const material = await waitReady(app, b.cookie, id);
      expect(material.file).toMatchObject({
        isImage: true,
        width: 3000,
        height: 2000,
      });
      expect(material.preview).toEqual({
        thumb: `/api/materials/${id}/preview/thumb`,
        large: `/api/materials/${id}/preview/large`,
      });

      for (const [size, side] of [
        ['thumb', 320],
        ['large', 1600],
      ] as const) {
        const res = await http()
          .get(`/api/materials/${id}/preview/${size}`)
          .set('Cookie', b.cookie)
          .buffer(true)
          .parse((r, cb) => {
            const chunks: Buffer[] = [];
            r.on('data', (c: Buffer) => chunks.push(c));
            r.on('end', () => cb(null, Buffer.concat(chunks)));
          })
          .expect(200)
          .expect('Content-Type', 'image/webp');
        const meta = await sharp(res.body as Buffer).metadata();
        expect(meta.format).toBe('webp');
        expect(Math.max(meta.width, meta.height)).toBe(side);
        expect(meta.exif).toBeUndefined();
        expect((res.body as Buffer).includes('secret-location-data')).toBe(
          false,
        );
      }
    });

    it('a picture rotated by EXIF is described as people see it', async () => {
      const { a, conv } = await direct();
      const jpeg = await sharp({
        create: { width: 400, height: 200, channels: 3, background: '#000' },
      })
        .jpeg()
        .withMetadata({ orientation: 6 })
        .toBuffer();
      const id = await upload(app, a.cookie, conv, 'turned.jpg', jpeg);
      const material = await waitReady(app, a.cookie, id);
      expect(material.file).toMatchObject({ width: 200, height: 400 });
    });
  });

  describe('library', () => {
    it('lists newest first, pages, searches', async () => {
      const { a, b, conv } = await direct();
      const ids: string[] = [];
      for (const name of ['alpha.txt', 'beta.txt', 'gamma.txt']) {
        ids.push(await upload(app, a.cookie, conv, name, Buffer.from(name)));
      }
      for (const id of ids) await waitReady(app, a.cookie, id);
      const all = await list(b, conv);
      expect(all.materials.map((m: { id: string }) => m.id)).toEqual(
        ids.toReversed(),
      );
      expect(all.next).toBeNull();
      const found = await list(b, conv, '?q=BET');
      expect(
        found.materials.map((m: { file: { name: string } }) => m.file.name),
      ).toEqual(['beta.txt']);
    });

    it('an unfinished upload is visible to its uploader only', async () => {
      const { a, b, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'half' },
        10,
      ).expect(201);
      const id = uploadId(created.headers.location);
      expect(
        (await list(a, conv)).materials.map((m: { id: string }) => m.id),
      ).toContain(id);
      expect((await list(b, conv)).materials).toEqual([]);
      await http()
        .get(`/api/materials/${id}`)
        .set('Cookie', b.cookie)
        .expect(404);
      await http()
        .get(`/api/materials/${id}/file`)
        .set('Cookie', a.cookie)
        .expect(404);
    });

    it('everyone with the library open hears about changes live', async () => {
      const { a, b, conv } = await direct();
      const socket = await connectLive(url, { cookie: b.cookie });
      await ask(socket, 'join', { conv });
      const added = next(socket, 'material');
      const id = await upload(
        app,
        a.cookie,
        conv,
        'live.txt',
        Buffer.from('x'),
      );
      expect(await added).toEqual({ conv, id, change: 'added' });
      const updated = next(socket, 'material');
      expect(await updated).toEqual({ conv, id, change: 'updated' });
      const removed = next(socket, 'material');
      await http()
        .delete(`/api/materials/${id}`)
        .set('Cookie', a.cookie)
        .expect(204);
      expect(await removed).toEqual({ conv, id, change: 'removed' });
      socket.close();
    });
  });

  describe('quota (Free 2 MB, Pro 4 MB here)', () => {
    it('counts from the start of an upload; refuses what does not fit', async () => {
      const { a, conv } = await direct();
      expect(await storageOf(app, a.cookie)).toEqual({
        used: 0,
        limit: 2 * MB,
        plan: 'free',
      });
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'one' },
        1.5 * MB,
      ).expect(201);
      expect((await storageOf(app, a.cookie)).used).toBe(1.5 * MB);
      const res = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'two' },
        600 * 1024,
      ).expect(413);
      expect(res.text).toContain('Not enough storage space');
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'fits' },
        400 * 1024,
      ).expect(201);
    });

    it('Pro gives more; when Pro ends nothing is deleted, but nothing new fits', async () => {
      const { a, conv } = await direct();
      await setPro(prisma, a, 30);
      expect(await storageOf(app, a.cookie)).toMatchObject({
        limit: 4 * MB,
        plan: 'pro',
      });
      const id = await upload(
        app,
        a.cookie,
        conv,
        'big.bin',
        Buffer.alloc(3 * MB),
      );
      await waitReady(app, a.cookie, id);
      await setPro(prisma, a, -1);
      expect(await storageOf(app, a.cookie)).toEqual({
        used: 3 * MB,
        limit: 2 * MB,
        plan: 'free',
      });
      await waitReady(app, a.cookie, id);
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'more' },
        1,
      ).expect(413);
    });

    it('uploads started at the same moment cannot overrun the quota', async () => {
      const { a, conv } = await direct();
      const results = await Promise.all(
        Array.from({ length: 6 }, (_, i) =>
          tusCreate(
            app,
            a.cookie,
            { conversationId: conv, filename: `p${i}` },
            800 * 1024,
          ),
        ),
      );
      expect(results.filter((r) => r.status === 201)).toHaveLength(2);
      expect(results.filter((r) => r.status === 413)).toHaveLength(4);
      expect((await storageOf(app, a.cookie)).used).toBe(1600 * 1024);
    });

    it('deleting gives the space back and removes the file from storage', async () => {
      const { a, conv } = await direct();
      const id = await upload(
        app,
        a.cookie,
        conv,
        'gone.bin',
        Buffer.alloc(MB),
      );
      await waitReady(app, a.cookie, id);
      expect((await storageOf(app, a.cookie)).used).toBe(MB);
      await http()
        .delete(`/api/materials/${id}`)
        .set('Cookie', a.cookie)
        .expect(204);
      expect((await storageOf(app, a.cookie)).used).toBe(0);
      const storage = app.get(StorageService);
      await eventually(async () => (await storage.get(id)) === null);
      await http()
        .get(`/api/materials/${id}`)
        .set('Cookie', a.cookie)
        .expect(404);
    });

    it('an upload never finished expires and gives its space back', async () => {
      const { a, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'stale' },
        MB,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await tusPatch(app, a.cookie, id, 0, Buffer.alloc(1000)).expect(204);
      const service = app.get(MaterialsService);
      expect(await service.expireUploads(new Date())).toEqual([]); // not yet
      const expired = await service.expireUploads(
        new Date(Date.now() + 25 * 60 * 60 * 1000),
      );
      // Other tests' unfinished uploads expire too: this one is among them.
      expect(expired).toContain(id);
      expect((await storageOf(app, a.cookie)).used).toBe(0);
      await tusHead(app, a.cookie, id).expect(404);
    });

    it('the uploader can cancel an upload (tus DELETE)', async () => {
      const { a, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'cancel' },
        MB,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await http()
        .delete(`/api/materials/uploads/${id}`)
        .set('Cookie', a.cookie)
        .set('Origin', 'http://localhost:4400')
        .set('Tus-Resumable', '1.0.0')
        .expect(204);
      await eventually(async () => (await storageOf(app, a.cookie)).used === 0);
    });
  });

  describe('who deletes what', () => {
    it('in a direct conversation each deletes only their own', async () => {
      const { a, b, conv } = await direct();
      const id = await upload(
        app,
        a.cookie,
        conv,
        'mine.txt',
        Buffer.from('x'),
      );
      expect((await waitReady(app, a.cookie, id)).canDelete).toBe(true);
      expect((await waitReady(app, b.cookie, id)).canDelete).toBe(false);
      await http()
        .delete(`/api/materials/${id}`)
        .set('Cookie', b.cookie)
        .expect(403);
    });

    it('in a room the owner and admins delete anything, members only their own', async () => {
      const [owner, admin, m1, m2] = await users(app, 4);
      const room = await rooms.room(owner, [admin, m1, m2]);
      await rooms.setRole(owner, room, admin, 'ADMIN').expect(200);
      const ids = [];
      for (let i = 0; i < 3; i++)
        ids.push(await upload(app, m1.cookie, room, `f${i}`, Buffer.from('x')));
      for (const id of ids) await waitReady(app, m1.cookie, id);
      await http()
        .delete(`/api/materials/${ids[0]}`)
        .set('Cookie', m2.cookie)
        .expect(403);
      await http()
        .delete(`/api/materials/${ids[0]}`)
        .set('Cookie', admin.cookie)
        .expect(204);
      await http()
        .delete(`/api/materials/${ids[1]}`)
        .set('Cookie', owner.cookie)
        .expect(204);
      await http()
        .delete(`/api/materials/${ids[2]}`)
        .set('Cookie', m1.cookie)
        .expect(204);
    });

    it('after leaving a room the uploader still sees and frees their files', async () => {
      const [owner, m] = await users(app, 2);
      const room = await rooms.room(owner, [m]);
      const id = await upload(
        app,
        m.cookie,
        room,
        'left-behind.bin',
        Buffer.alloc(1000),
      );
      await waitReady(app, m.cookie, id);
      await rooms.leave(m, room).expect(204);
      await http()
        .get(`/api/materials/${id}`)
        .set('Cookie', m.cookie)
        .expect(404);
      const mine = await http()
        .get('/api/materials/mine')
        .set('Cookie', m.cookie)
        .expect(200);
      expect(mine.body.materials).toEqual([
        expect.objectContaining({
          id,
          conversationId: room,
          name: 'left-behind.bin',
          size: 1000,
        }),
      ]);
      await http()
        .delete(`/api/materials/${id}`)
        .set('Cookie', m.cookie)
        .expect(204);
      expect((await storageOf(app, m.cookie)).used).toBe(0);
    });

    it("deleting a room removes its library and gives everyone's space back", async () => {
      const [owner, m] = await users(app, 2);
      const room = await rooms.room(owner, [m]);
      const id = await upload(app, m.cookie, room, 'r.bin', Buffer.alloc(5000));
      await waitReady(app, m.cookie, id);
      await rooms.delete(owner, room).expect(204);
      expect((await storageOf(app, m.cookie)).used).toBe(0);
      const storage = app.get(StorageService);
      await eventually(async () => (await storage.get(id)) === null);
    });

    it('deleting an account removes their files and the direct conversation library', async () => {
      const { a, b, conv } = await direct();
      const fromB = await upload(
        app,
        b.cookie,
        conv,
        'b.bin',
        Buffer.alloc(2000),
      );
      await waitReady(app, b.cookie, fromB);
      expect((await storageOf(app, b.cookie)).used).toBe(2000);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', a.cookie)
        .send({ password: a.credentials.password })
        .expect(204);
      expect((await storageOf(app, b.cookie)).used).toBe(0);
      expect(await prisma.material.count({ where: { id: fromB } })).toBe(0);
    });
  });

  describe('links', () => {
    it('a page preview: Open Graph title, description, site and picture (re-encoded by us)', async () => {
      const { a, b, conv } = await direct();
      const res = await addLink(a, conv, `${siteUrl}/page`).expect(201);
      expect(res.body.material).toMatchObject({
        kind: 'LINK',
        status: 'PROCESSING',
        link: { url: `${siteUrl}/page` },
      });
      const material = await waitReady(app, b.cookie, res.body.material.id);
      expect(material.link).toEqual({
        url: `${siteUrl}/page`,
        title: 'Морзе & телетайп',
        description: 'Как работает посимвольная передача',
        siteName: 'Example',
      });
      expect(material.preview).not.toBeNull();
      const thumb = await http()
        .get(material.preview.thumb)
        .set('Cookie', b.cookie)
        .expect(200)
        .expect('Content-Type', 'image/webp');
      expect(thumb.headers['content-length']).toBeDefined();
    });

    it('pages in windows-1251 read correctly', async () => {
      const { a, conv } = await direct();
      const res = await addLink(a, conv, `${siteUrl}/cp1251`).expect(201);
      const material = await waitReady(app, a.cookie, res.body.material.id);
      expect(material.link.title).toBe('Привет');
    });

    it('page text is cleaned: no bidi tricks or control characters, length capped', async () => {
      const { a, conv } = await direct();
      const res = await addLink(a, conv, `${siteUrl}/tricky`).expect(201);
      const material = await waitReady(app, a.cookie, res.body.material.id);
      expect(material.link.title).toBe('Safegpj.exe title line');
      expect(material.link.description).toHaveLength(1000);
    });

    it('no preview, but the link still works: not a page, a zip bomb, a redirect inside', async () => {
      const { a, conv } = await direct();
      for (const path of ['/zip', '/bomb', '/to-private', '/missing']) {
        const res = await addLink(a, conv, `${siteUrl}${path}`).expect(201);
        const material = await waitReady(app, a.cookie, res.body.material.id);
        expect(material.link).toMatchObject({
          url: `${siteUrl}${path}`,
          title: null,
        });
        expect(material.preview).toBeNull();
      }
    });

    it('links count nothing against the quota', async () => {
      const { a, conv } = await direct();
      await addLink(a, conv, `${siteUrl}/page`).expect(201);
      expect((await storageOf(app, a.cookie)).used).toBe(0);
    });
  });
});
