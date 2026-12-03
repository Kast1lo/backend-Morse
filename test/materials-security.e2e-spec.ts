import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { PrismaClient } from '../src/generated/prisma/client';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';
import { FRONTEND, openDirect, sleep } from './utils/live';
import {
  tusCreate,
  tusHead,
  tusPatch,
  upload,
  uploadId,
  waitReady,
} from './utils/materials';
import { roomsApi, type TestUser, users } from './utils/rooms';

const SOME_ID = '0192f3a4-5b6c-7d8e-9f01-23456789abcd';

/** Production rules here: link previews never reach this machine or private networks. */
describe('Materials security (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let rooms: ReturnType<typeof roomsApi>;
  let internal: Server;
  let internalPort: number;
  let internalHits = 0;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({ throttle: { ttl: 60_000, limit: 100_000 } });
    rooms = roomsApi(app);
    // Stands for an internal service (admin panel, cloud metadata...) an attacker wants read.
    internal = createServer((_req, res) => {
      internalHits++;
      res.setHeader('Content-Type', 'text/html');
      res.end('<title>INTERNAL SECRET</title>');
    });
    await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
    internalPort = (internal.address() as AddressInfo).port;
  });

  afterAll(async () => {
    await app.close();
    internal.close();
    await prisma.$disconnect();
  });

  async function direct(): Promise<{ a: TestUser; b: TestUser; conv: string }> {
    const [a, b] = await users(app, 2);
    const conv = await openDirect(app, a.cookie, b.credentials.username);
    return { a, b, conv };
  }

  const download = (u: TestUser, id: string) =>
    http()
      .get(`/api/materials/${id}/file`)
      .set('Cookie', u.cookie)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      });

  describe('every route needs a session', () => {
    it.each([
      ['get', `/api/conversations/${SOME_ID}/materials`],
      ['post', `/api/conversations/${SOME_ID}/materials/links`],
      ['get', '/api/materials/storage'],
      ['get', '/api/materials/mine'],
      ['get', `/api/materials/${SOME_ID}`],
      ['get', `/api/materials/${SOME_ID}/file`],
      ['get', `/api/materials/${SOME_ID}/preview/thumb`],
      ['delete', `/api/materials/${SOME_ID}`],
      ['post', '/api/materials/uploads'],
      ['patch', `/api/materials/uploads/${SOME_ID}`],
      ['head', `/api/materials/uploads/${SOME_ID}`],
    ] as const)('%s %s → 401', async (method, path) => {
      await http()[method](path).set('Origin', FRONTEND).expect(401);
    });
  });

  describe('outsiders learn nothing', () => {
    it("someone else's material answers like a missing one, everywhere", async () => {
      const { a, conv } = await direct();
      const outsider = await registerUser(app);
      const id = await upload(
        app,
        a.cookie,
        conv,
        'private.txt',
        Buffer.from('secret'),
      );
      await waitReady(app, a.cookie, id);
      for (const path of [
        `/api/materials/${id}`,
        `/api/materials/${id}/file`,
        `/api/materials/${id}/preview/thumb`,
      ]) {
        const hidden = await http()
          .get(path)
          .set('Cookie', outsider.cookie)
          .expect(404);
        const missing = await http()
          .get(path.replace(id, SOME_ID))
          .set('Cookie', outsider.cookie)
          .expect(404);
        expect(hidden.body).toEqual(missing.body);
      }
      await http()
        .get(`/api/conversations/${conv}/materials`)
        .set('Cookie', outsider.cookie)
        .expect(404);
      await http()
        .delete(`/api/materials/${id}`)
        .set('Cookie', outsider.cookie)
        .expect(404);
    });

    it('cannot upload into, or link into, a conversation one is not in', async () => {
      const { conv } = await direct();
      const outsider = await registerUser(app);
      await tusCreate(
        app,
        outsider.cookie,
        { conversationId: conv, filename: 'x' },
        10,
      ).expect(404);
      await http()
        .post(`/api/conversations/${conv}/materials/links`)
        .set('Cookie', outsider.cookie)
        .send({ url: 'https://example.com' })
        .expect(404);
      expect(
        await prisma.material.count({ where: { conversationId: conv } }),
      ).toBe(0);
    });

    it("nobody can continue, inspect or cancel someone else's upload — not even the other member", async () => {
      const { a, b, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'mine' },
        100,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await tusPatch(app, b.cookie, id, 0, Buffer.alloc(100, 0x41)).expect(404);
      await tusHead(app, b.cookie, id).expect(404);
      await http()
        .delete(`/api/materials/uploads/${id}`)
        .set('Cookie', b.cookie)
        .set('Origin', FRONTEND)
        .set('Tus-Resumable', '1.0.0')
        .expect(404);
      // The owner's upload is untouched.
      const head = await tusHead(app, a.cookie, id).expect(200);
      expect(head.headers['upload-offset']).toBe('0');
    });

    it('a removed member loses the library at once', async () => {
      const [owner, m] = await users(app, 2);
      const room = await rooms.room(owner, [m]);
      const id = await upload(
        app,
        owner.cookie,
        room,
        'r.txt',
        Buffer.from('x'),
      );
      await waitReady(app, m.cookie, id);
      await rooms.remove(owner, room, m).expect(204);
      await download(m, id).expect(404);
    });
  });

  describe('hostile files', () => {
    it('names cannot carry paths, bidi tricks or header injection', async () => {
      const { a, conv } = await direct();
      const cases: [string, string][] = [
        ['../../etc/passwd', 'passwd'],
        ['C:\\Windows\\evil.dll', 'evil.dll'],
        ['photo\u202Egpj.exe', 'photogpj.exe'],
        ['a\r\nSet-Cookie: x=1', 'a Set-Cookie: x=1'],
        ['..', 'file'],
        ['', 'file'],
      ];
      for (const [raw, clean] of cases) {
        const id = await upload(app, a.cookie, conv, raw, Buffer.from('x'));
        const material = await waitReady(app, a.cookie, id);
        expect(material.file.name).toBe(clean);
        const res = await download(a, id).expect(200);
        expect(res.headers['set-cookie']).toBeUndefined();
        expect(res.headers['content-disposition']).toMatch(/^attachment; /);
      }
    });

    it('HTML and SVG are served as inert bytes to download, never rendered', async () => {
      const { a, b, conv } = await direct();
      for (const [name, body] of [
        ['page.html', '<script>alert(document.cookie)</script>'],
        [
          'img.svg',
          '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script></svg>',
        ],
      ]) {
        const id = await upload(app, a.cookie, conv, name, Buffer.from(body));
        const material = await waitReady(app, b.cookie, id);
        expect(material.file.isImage).toBe(false);
        expect(material.preview).toBeNull();
        const res = await download(b, id).expect(200);
        expect(res.headers['content-type']).toBe('application/octet-stream');
        expect(res.headers['content-disposition']).toMatch(/^attachment; /);
        expect(res.headers['content-security-policy']).toContain('sandbox');
        expect(res.headers['x-content-type-options']).toBe('nosniff');
      }
    });

    it('a file pretending to be an image is just a file; a broken image does no harm', async () => {
      const { a, conv } = await direct();
      const fake = await upload(
        app,
        a.cookie,
        conv,
        'photo.png',
        Buffer.from('not an image at all'),
      );
      expect((await waitReady(app, a.cookie, fake)).file.isImage).toBe(false);
      // Real PNG signature, garbage after it.
      const broken = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(500, 0xff),
      ]);
      const id = await upload(app, a.cookie, conv, 'broken.png', broken);
      const material = await waitReady(app, a.cookie, id);
      expect(material.file.isImage).toBe(false);
      expect(material.preview).toBeNull();
    });

    it('an image claiming enormous dimensions is not decoded (pixel bomb)', async () => {
      const { a, conv } = await direct();
      // PNG header saying 100000 x 100000 pixels.
      const ihdr = Buffer.alloc(13);
      ihdr.writeUInt32BE(100_000, 0);
      ihdr.writeUInt32BE(100_000, 4);
      ihdr[8] = 8;
      ihdr[9] = 2;
      const bomb = Buffer.concat([
        Buffer.from([
          0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
        ]),
        Buffer.from('IHDR'),
        ihdr,
        Buffer.alloc(4),
      ]);
      const id = await upload(app, a.cookie, conv, 'bomb.png', bomb);
      expect((await waitReady(app, a.cookie, id)).preview).toBeNull();
    });
  });

  describe('hostile uploads', () => {
    it('the size must be declared up front, above zero', async () => {
      const { a, conv } = await direct();
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        null,
      ).expect(400);
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        null,
        {
          'Upload-Defer-Length': '1',
        },
      ).expect(400);
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        0,
      ).expect(400);
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        -5,
      ).expect(400);
    });

    it('more than any quota is refused before anything is stored', async () => {
      const { a, conv } = await direct();
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        10 ** 13,
      ).expect(413);
    });

    it('sending more bytes than declared is refused', async () => {
      const { a, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        10,
      ).expect(201);
      const id = uploadId(created.headers.location);
      await tusPatch(app, a.cookie, id, 0, Buffer.alloc(100)).expect(413);
    });

    it('a missing or invalid conversation id is refused', async () => {
      const a = await registerUser(app);
      await tusCreate(app, a.cookie, { filename: 'x' }, 10).expect(404);
      await tusCreate(
        app,
        a.cookie,
        { conversationId: 'nope', filename: 'x' },
        10,
      ).expect(404);
    });

    it('uploads from another site are refused (CSRF)', async () => {
      const { a, conv } = await direct();
      await tusCreate(
        app,
        a.cookie,
        { conversationId: conv, filename: 'x' },
        10,
        {
          Origin: 'https://evil.example',
          'Sec-Fetch-Site': 'cross-site',
        },
      ).expect(403);
    });

    it('nothing the client sends next to the file is kept with it', async () => {
      const { a, conv } = await direct();
      const created = await tusCreate(
        app,
        a.cookie,
        {
          conversationId: conv,
          filename: 'x.txt',
          filetype: 'text/html',
        } as never,
        5,
      ).expect(201);
      const id = uploadId(created.headers.location);
      const head = await tusHead(app, a.cookie, id).expect(200);
      expect(head.headers['upload-metadata'] ?? '').toBe('');
    });

    it('internal errors never reach the client', async () => {
      const { a } = await direct();
      const res = await tusCreate(
        app,
        a.cookie,
        { conversationId: SOME_ID, filename: 'x' },
        10,
      );
      expect(res.text).not.toMatch(/prisma|stack|at \w+ \(|sql/i);
    });
  });

  describe('links: the server never fetches inside (SSRF)', () => {
    const add = (u: TestUser, conv: string, link: string) =>
      http()
        .post(`/api/conversations/${conv}/materials/links`)
        .set('Cookie', u.cookie)
        .send({ url: link });

    it.each([
      ['loopback', () => `http://127.0.0.1:${internalPort}/`],
      ['localhost by name', () => `http://localhost:${internalPort}/`],
      ['IPv6 loopback', () => `http://[::1]:${internalPort}/`],
      ['decimal IP', () => `http://2130706433:${internalPort}/`],
      ['IPv4-mapped IPv6', () => `http://[::ffff:127.0.0.1]:${internalPort}/`],
      ['cloud metadata', () => 'http://169.254.169.254/latest/meta-data/'],
      ['private network', () => 'http://10.0.0.1/'],
      ['zero address', () => `http://0.0.0.0:${internalPort}/`],
    ])('%s: saved as a link, never fetched', async (_name, link) => {
      const { a, conv } = await direct();
      const before = internalHits;
      const res = await add(a, conv, link()).expect(201);
      const material = await waitReady(app, a.cookie, res.body.material.id);
      expect(material.link.title).toBeNull();
      expect(material.preview).toBeNull();
      await sleep(50);
      expect(internalHits).toBe(before);
    });

    it.each([
      ['javascript:', 'javascript:alert(1)'],
      ['data:', 'data:text/html,<script>alert(1)</script>'],
      ['file:', 'file:///etc/passwd'],
      ['ftp:', 'ftp://example.com/'],
      ['credentials', 'https://user:pass@example.com/'],
      ['not a URL', 'just text'],
      ['too long', `https://example.com/${'a'.repeat(2100)}`],
    ])('%s is refused', async (_name, link) => {
      const { a, conv } = await direct();
      await add(a, conv, link).expect(400);
    });
  });
});
