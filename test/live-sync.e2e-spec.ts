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
  disconnected,
  listen,
  next,
  openDirect,
  sleep,
} from './utils/live';
import { roomsApi } from './utils/rooms';
import { LiveGateway } from '../src/modules/live/live.gateway';
import type { Server } from 'socket.io';

const IDLE_MS = 600;
const GRACE_MS = 500;

/**
 * B6: reconnects, missed events, retries, and several servers sharing one Redis.
 * Two app instances run side by side here, as two servers of one deployment would.
 */
describe('Live sync (e2e)', () => {
  let app: NestExpressApplication;
  let app2: NestExpressApplication;
  let prisma: PrismaClient;
  let url: string;
  let url2: string;
  const sockets: Socket[] = [];

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    const env = {
      LIVE_COMMIT_IDLE_MS: String(IDLE_MS),
      LIVE_SWEEP_MS: '50',
      LIVE_PRESENCE_GRACE_MS: String(GRACE_MS),
    };
    app = await createTestApp({ env });
    app2 = await createTestApp({ env });
    url = await listen(app);
    url2 = await listen(app2);
  });

  afterEach(() => {
    while (sockets.length) sockets.pop()!.close();
  });

  afterAll(async () => {
    await app.close();
    await app2?.close();
    await prisma.$disconnect();
  });

  const connect = async (cookie: string, to = url) => {
    const socket = await connectLive(to, { cookie });
    sockets.push(socket);
    return socket;
  };

  /** Two users in a direct conversation, both joined, each on the server given. */
  async function pair(serverA = url, serverB = url) {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const conv = await openDirect(app, a.cookie, b.credentials.username);
    const sa = await connect(a.cookie, serverA);
    const sb = await connect(b.cookie, serverB);
    expect(await ask(sa, 'join', { conv })).toMatchObject({ ok: true });
    expect(await ask(sb, 'join', { conv })).toMatchObject({ ok: true });
    return { a, b, conv, sa, sb };
  }

  const type = (
    socket: Socket,
    conv: string,
    seq: number,
    at: number,
    insert: string,
  ) =>
    ask(socket, 'type', {
      conv,
      seq,
      ops: [{ at, insert }],
      cursor: at + insert.length,
    });

  describe('catching up', () => {
    it('someone who was away reconnects and gets the line exactly as it is now', async () => {
      const { a, b, conv, sa, sb } = await pair();
      await type(sa, conv, 1, 0, 'hel');
      sb.close();
      await type(sa, conv, 2, 3, 'lo');
      await type(sa, conv, 3, 5, '!');

      const back = await connect(b.cookie);
      const snapshot = await ask(back, 'join', { conv });
      expect(snapshot.lines).toEqual([
        { author: a.user.id, text: 'hello!', seq: 3, cursor: 6 },
      ]);
      // ...and follows from there.
      const typed = next(back, 'typed');
      await type(sa, conv, 4, 6, '?');
      expect(await typed).toMatchObject({ author: a.user.id, seq: 4 });
    });

    it('seq grows by exactly one per batch and per commit, so a gap is always visible', async () => {
      const { conv, sa, sb } = await pair();
      const typed = collect<{ seq: number }>(sb, 'typed');
      for (let i = 1; i <= 5; i++) await type(sa, conv, i, i - 1, 'x');
      const committed = await next<{ seq: number }>(sb, 'committed', 3000);
      expect(typed.map((t) => t.seq)).toEqual([1, 2, 3, 4, 5]);
      expect(committed.seq).toBe(6);
    });

    it('join again = resync: a fresh snapshot, and nobody is told anything', async () => {
      const { a, conv, sa, sb } = await pair();
      await type(sa, conv, 1, 0, 'abc');
      const presence = collect(sa, 'presence');
      const again = await ask(sb, 'join', { conv });
      expect(again).toMatchObject({
        ok: true,
        lines: [{ author: a.user.id, text: 'abc', seq: 1 }],
      });
      await sleep(100);
      expect(presence).toEqual([]);
    });

    it('a phrase committed while someone was offline is in their snapshot', async () => {
      const { a, b, conv, sa, sb } = await pair();
      sb.close();
      await type(sa, conv, 1, 0, 'said while you were away');
      await sleep(IDLE_MS + 300);
      const back = await connect(b.cookie);
      const snapshot = await ask(back, 'join', { conv });
      expect(snapshot.phrases).toEqual([
        expect.objectContaining({
          author: a.user.id,
          text: 'said while you were away',
        }),
      ]);
      // The line itself is empty now, its seq moved on by the commit.
      expect(snapshot.lines).toEqual([
        { author: a.user.id, text: '', seq: 2, cursor: 0 },
      ]);
    });
  });

  describe('the author on a bad network', () => {
    it('a batch sent twice (ack lost) is not applied twice', async () => {
      const { conv, sa, sb } = await pair();
      expect(await type(sa, conv, 1, 0, 'hi')).toEqual({ ok: true, seq: 1 });
      const typed = collect(sb, 'typed');
      const retry = await type(sa, conv, 1, 0, 'hi');
      // Tells the client where the line is: same seq, same text, so the batch had landed.
      expect(retry).toMatchObject({
        error: 'out_of_sync',
        line: { text: 'hi', seq: 1 },
      });
      await sleep(100);
      expect(typed).toEqual([]);
      const line = (await ask(sb, 'join', { conv })).lines[0];
      expect(line.text).toBe('hi');
    });

    it('the author reconnects mid-line and carries on from it', async () => {
      const { a, conv, sa, sb } = await pair();
      await type(sa, conv, 1, 0, 'hel');
      sa.close();
      const back = await connect(a.cookie);
      const snapshot = await ask(back, 'join', { conv });
      const mine = snapshot.lines.find(
        (l: { author: string }) => l.author === a.user.id,
      );
      expect(mine).toEqual({
        author: a.user.id,
        text: 'hel',
        seq: 1,
        cursor: 3,
      });

      const typed = next(sb, 'typed');
      expect(await type(back, conv, mine.seq + 1, 3, 'lo')).toEqual({
        ok: true,
        seq: 2,
      });
      expect(await typed).toMatchObject({
        author: a.user.id,
        seq: 2,
        ops: [{ at: 3, insert: 'lo' }],
      });
    });

    it('a line left behind by a dropped connection is still committed', async () => {
      const { a, conv, sa, sb } = await pair();
      await type(sa, conv, 1, 0, 'cut off');
      sa.close();
      const phrase = await next(sb, 'committed', 3000);
      expect(phrase).toMatchObject({ author: a.user.id, text: 'cut off' });
    });
  });

  describe('presence on flaky connections', () => {
    it('a drop shorter than the grace is invisible to the others', async () => {
      const { a, conv, sa, sb } = await pair();
      const events = collect(sb, 'presence');
      sa.close();
      await sleep(GRACE_MS / 3);
      const back = await connect(a.cookie);
      await ask(back, 'join', { conv });
      await sleep(GRACE_MS + 200);
      expect(events).toEqual([]);
    });

    it('a real departure is announced once, after the grace', async () => {
      const { a, conv, sa, sb } = await pair();
      const events = collect(sb, 'presence');
      const started = Date.now();
      sa.close();
      const left = await next(sb, 'presence', 3000);
      expect(left).toEqual({ conv, user: a.user.id, here: false });
      expect(Date.now() - started).toBeGreaterThanOrEqual(GRACE_MS - 20);
      await sleep(200);
      expect(events).toHaveLength(1);
    });

    it('coming back through another server within the grace is invisible too', async () => {
      const { a, conv, sa, sb } = await pair();
      const events = collect(sb, 'presence');
      sa.close();
      const back = await connect(a.cookie, url2);
      await ask(back, 'join', { conv });
      await sleep(GRACE_MS + 200);
      // Here:true from the other server is allowed (presence is a set); "left" is not.
      expect(events.filter((e) => e.here === false)).toEqual([]);
    });
  });

  describe('security', () => {
    it('a client that cannot keep up is disconnected, and resyncs on return', async () => {
      const { b, conv, sa, sb } = await pair();
      const server = (app.get(LiveGateway) as unknown as { server: Server })
        .server;
      const serverSide = [...server.sockets.sockets.values()].find(
        (s) => (s.data as { user?: { id: string } }).user?.id === b.user.id,
      )!;
      // As if megabytes were stuck in the WebSocket waiting for a client that is not reading.
      const ws = (
        serverSide.conn as unknown as { transport: { socket: object } }
      ).transport.socket;
      Object.defineProperty(ws, 'bufferedAmount', { value: 64 * 1024 * 1024 });

      expect(await disconnected(sb)).toBe('io server disconnect');
      await type(sa, conv, 1, 0, 'meanwhile');
      const back = await connect(b.cookie);
      expect((await ask(back, 'join', { conv })).lines[0]).toMatchObject({
        text: 'meanwhile',
      });
    });

    it('server-to-server messages cannot be sent by a client', async () => {
      const { a, conv, sa, sb } = await pair();
      const removed = collect(sb, 'removed');
      sa.emit('live:evict', conv, `conv:${conv}`);
      await sleep(150);
      expect(removed).toEqual([]);
      const typed = next(sb, 'typed');
      await type(sa, conv, 1, 0, 'still connected');
      expect(await typed).toMatchObject({ author: a.user.id });
    });
  });

  describe('several servers', () => {
    it('people on different servers see each other type, commit and come and go', async () => {
      const { a, b, conv, sa, sb } = await pair(url, url2);
      const typed = next(sb, 'typed');
      await type(sa, conv, 1, 0, 'across');
      expect(await typed).toMatchObject({ author: a.user.id, seq: 1 });

      const phrases = collect<{ author: string; text: string }>(
        sa,
        'committed',
      );
      await type(sb, conv, 1, 0, 'back at you');
      await sleep(IDLE_MS + 400);
      expect(phrases).toContainEqual(
        expect.objectContaining({ author: b.user.id, text: 'back at you' }),
      );

      const snapshot = await ask(sa, 'join', { conv });
      expect(new Set(snapshot.here)).toEqual(new Set([a.user.id, b.user.id]));
    });

    it('a member removed through one server is cut off on the other at once', async () => {
      const rooms = roomsApi(app);
      const [owner, m] = [await registerUser(app), await registerUser(app)];
      const id = await rooms.room(owner, [m]);
      const so = await connect(owner.cookie, url);
      const sm = await connect(m.cookie, url2);
      await ask(so, 'join', { conv: id });
      await ask(sm, 'join', { conv: id });

      const removed = next(sm, 'removed');
      await rooms.remove(owner, id, m).expect(204);
      expect(await removed).toEqual({ conv: id });
      const typed = collect(sm, 'typed');
      await type(so, id, 1, 0, 'not for you');
      await sleep(150);
      expect(typed).toEqual([]);
      expect(await ask(sm, 'join', { conv: id })).toEqual({
        error: 'not_found',
      });
    });

    it('signing out through one server disconnects the sockets on the other', async () => {
      const u = await registerUser(app);
      const s2 = await connect(u.cookie, url2);
      const gone = disconnected(s2);
      await request(app.getHttpServer())
        .post('/api/auth/logout')
        .set('Cookie', u.cookie)
        .expect(204);
      expect(await gone).toBe('io server disconnect');
    });

    it('a server going away loses nothing: clients reconnect to another and resync', async () => {
      const { a, b, conv, sa } = await pair(url, url2);
      await type(sa, conv, 1, 0, 'still here');
      await app2.close();
      app2 = undefined as unknown as NestExpressApplication;

      const back = await connect(b.cookie, url);
      const snapshot = await ask(back, 'join', { conv });
      expect(snapshot.lines).toEqual([
        expect.objectContaining({
          author: a.user.id,
          text: 'still here',
          seq: 1,
        }),
      ]);
      const typed = next(back, 'typed');
      await type(sa, conv, 2, 10, '!');
      expect(await typed).toMatchObject({ seq: 2 });
    });
  });
});
