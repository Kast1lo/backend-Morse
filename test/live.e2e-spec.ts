import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { Socket } from 'socket.io-client';
import type { PrismaClient } from '../src/generated/prisma/client';
import { applyOps } from '../src/modules/live/live-line';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import {
  createTestPrisma,
  databaseContaining,
  redisContaining,
  resetDatabase,
  resetRedis,
} from './utils/database';
import {
  ask,
  collect,
  connectLive,
  listen,
  next,
  openDirect,
  sleep,
} from './utils/live';
import type { Op } from '../src/modules/live/interfaces/live-line.interface';

const IDLE_MS = 400;
const PHRASE_TTL_MS = 1500;

type Typed = {
  conv: string;
  author: string;
  seq: number;
  ops: Op[];
  cursor: number;
};

describe('Live typing (e2e)', () => {
  let app: NestExpressApplication;
  let prisma: PrismaClient;
  let url: string;
  const sockets: Socket[] = [];

  const connect = async (cookie: string) => {
    const socket = await connectLive(url, { cookie });
    sockets.push(socket);
    return socket;
  };

  /** Two people with a direct conversation, both connected and in it. */
  async function pair() {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const conv = await openDirect(app, a.cookie, b.credentials.username);
    const sa = await connect(a.cookie);
    const sb = await connect(b.cookie);
    expect(await ask(sa, 'join', { conv })).toMatchObject({ ok: true });
    expect(await ask(sb, 'join', { conv })).toMatchObject({ ok: true });
    return { a, b, conv, sa, sb };
  }

  /** What the other side sees: their copy of the author's line, rebuilt from `typed` events. */
  function mirror(socket: Socket, author: string) {
    const view = { text: '', cursor: 0, seqs: [] as number[] };
    socket.on('typed', (event: Typed) => {
      if (event.author !== author) return;
      const result = applyOps(view.text, event.ops);
      if (!result.ok) throw new Error(result.reason);
      view.text = result.text;
      view.cursor = event.cursor;
      view.seqs.push(event.seq);
    });
    socket.on('committed', (event: { author: string }) => {
      if (event.author === author) view.text = '';
    });
    return view;
  }

  beforeAll(async () => {
    prisma = createTestPrisma();
    await resetDatabase(prisma);
    await resetRedis();
    app = await createTestApp({
      env: {
        LIVE_COMMIT_IDLE_MS: String(IDLE_MS),
        LIVE_PHRASE_TTL_MS: String(PHRASE_TTL_MS),
        LIVE_SWEEP_MS: '50',
      },
    });
    url = await listen(app);
  });

  afterEach(() => {
    while (sockets.length) sockets.pop()!.close();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  describe('typing', () => {
    it('the other person sees every letter, in order, as it is typed', async () => {
      const { a, conv, sa, sb } = await pair();
      const seen = mirror(sb, a.user.id);

      const batches: Op[][] = [
        [{ at: 0, insert: 'п' }],
        [{ at: 1, insert: 'ри' }],
        [{ at: 3, insert: 'вет' }],
        [{ at: 6, insert: ', мир' }],
      ];
      let text = '';
      for (const [i, ops] of batches.entries()) {
        text = (applyOps(text, ops) as { text: string }).text;
        expect(
          await ask(sa, 'type', { conv, seq: i + 1, ops, cursor: text.length }),
        ).toEqual({
          ok: true,
          seq: i + 1,
        });
      }
      await sleep(100);
      expect(seen.text).toBe('привет, мир');
      expect(seen.seqs).toEqual([1, 2, 3, 4]);
      expect(seen.cursor).toBe(11);
    });

    it('erasing and editing in the middle are mirrored too', async () => {
      const { a, conv, sa, sb } = await pair();
      const seen = mirror(sb, a.user.id);
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'helo wrld' }],
        cursor: 9,
      });
      await ask(sa, 'type', {
        conv,
        seq: 2,
        ops: [{ at: 3, insert: 'l' }],
        cursor: 4,
      });
      await ask(sa, 'type', {
        conv,
        seq: 3,
        ops: [{ at: 7, insert: 'o' }],
        cursor: 8,
      });
      await ask(sa, 'type', {
        conv,
        seq: 4,
        ops: [{ at: 5, delete: 6 }],
        cursor: 5,
      });
      await sleep(100);
      expect(seen.text).toBe('hello');
      expect(seen.cursor).toBe(5);
    });

    it('a cursor move alone is sent to the other person', async () => {
      const { a, conv, sa, sb } = await pair();
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'abc' }],
        cursor: 3,
      });
      const moved = next<Typed>(sb, 'typed');
      await ask(sa, 'type', { conv, seq: 2, ops: [], cursor: 1 });
      expect(await moved).toEqual({
        conv,
        author: a.user.id,
        seq: 2,
        ops: [],
        cursor: 1,
      });
    });

    it('both people can type at the same time, each in their own line', async () => {
      const { a, b, conv, sa, sb } = await pair();
      const aSeesB = mirror(sa, b.user.id);
      const bSeesA = mirror(sb, a.user.id);
      await Promise.all(
        Array.from('hello').flatMap((ch, i) => [
          ask(sa, 'type', {
            conv,
            seq: i + 1,
            ops: [{ at: i, insert: ch }],
            cursor: i + 1,
          }),
          ask(sb, 'type', {
            conv,
            seq: i + 1,
            ops: [{ at: i, insert: ch.toUpperCase() }],
            cursor: i + 1,
          }),
        ]),
      );
      await sleep(100);
      expect(bSeesA.text).toBe('hello');
      expect(aSeesB.text).toBe('HELLO');
    });

    it("the author's other tabs follow along", async () => {
      const { a, conv, sa } = await pair();
      const tab2 = await connect(a.cookie);
      await ask(tab2, 'join', { conv });
      const seen = mirror(tab2, a.user.id);
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'from tab 1' }],
        cursor: 10,
      });
      await sleep(100);
      expect(seen.text).toBe('from tab 1');
    });

    it('a stale seq is answered with the current line, so the client can catch up', async () => {
      const { conv, sa } = await pair();
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'abc' }],
        cursor: 3,
      });
      const res = await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 3, insert: 'd' }],
        cursor: 4,
      });
      expect(res).toMatchObject({
        error: 'out_of_sync',
        line: { text: 'abc', seq: 1, cursor: 3 },
      });
    });

    it('two tabs typing into the same line: one wins, the other is told to catch up', async () => {
      const { a, conv, sa } = await pair();
      const tab2 = await connect(a.cookie);
      await ask(tab2, 'join', { conv });
      const results = await Promise.all([
        ask(sa, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'one' }],
          cursor: 3,
        }),
        ask(tab2, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'two' }],
          cursor: 3,
        }),
      ]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => r.error === 'out_of_sync')).toHaveLength(1);
    });
  });

  describe('a phrase is finished after a pause, then disappears', () => {
    it(`is committed after ${IDLE_MS} ms without typing, for everyone in the conversation`, async () => {
      const { a, conv, sa, sb } = await pair();
      const committedForA = next(sa, 'committed', 3000);
      const committedForB = next(sb, 'committed', 3000);
      const typedAt = Date.now();
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'done' }],
        cursor: 4,
      });

      const phrase = await committedForB;
      expect(Date.now() - typedAt).toBeGreaterThanOrEqual(IDLE_MS);
      expect(phrase).toEqual({
        conv,
        id: expect.any(String),
        author: a.user.id,
        text: 'done',
        at: expect.any(Number),
        seq: 2,
      });
      expect(await committedForA).toEqual(phrase);

      // The line is empty again, and typing goes on from the next seq.
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 3,
          ops: [{ at: 0, insert: 'next' }],
          cursor: 4,
        }),
      ).toEqual({ ok: true, seq: 3 });
    });

    it('typing keeps the line open; it is committed only once', async () => {
      const { conv, sa, sb } = await pair();
      const committed = collect(sb, 'committed');
      for (let i = 0; i < 6; i++) {
        await ask(sa, 'type', {
          conv,
          seq: i + 1,
          ops: [{ at: i, insert: 'x' }],
          cursor: i + 1,
        });
        await sleep(IDLE_MS / 2);
      }
      expect(committed).toEqual([]);
      await sleep(IDLE_MS + 300);
      expect(committed).toHaveLength(1);
      expect(committed[0].text).toBe('xxxxxx');
    });

    it('moving the cursor does not keep the line open', async () => {
      const { conv, sa, sb } = await pair();
      const committed = next(sb, 'committed', 3000);
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'abc' }],
        cursor: 3,
      });
      for (let seq = 2; seq < 8; seq++) {
        await ask(sa, 'type', { conv, seq, ops: [], cursor: seq % 3 });
        await sleep(IDLE_MS / 4);
      }
      expect((await committed).text).toBe('abc');
    });

    it('a line erased before the pause is not committed', async () => {
      const { conv, sa, sb } = await pair();
      const committed = collect(sb, 'committed');
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'oops' }],
        cursor: 4,
      });
      await ask(sa, 'type', {
        conv,
        seq: 2,
        ops: [{ at: 0, delete: 4 }],
        cursor: 0,
      });
      await sleep(IDLE_MS + 300);
      expect(committed).toEqual([]);
    });

    it('someone who opens the conversation gets the lines being typed and recent phrases', async () => {
      const { a, b, conv, sa, sb } = await pair();
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'said' }],
        cursor: 4,
      });
      await next(sb, 'committed', 3000);
      await ask(sa, 'type', {
        conv,
        seq: 3,
        ops: [{ at: 0, insert: 'typing' }],
        cursor: 6,
      });

      const late = await connect(b.cookie);
      const snapshot = await ask(late, 'join', { conv });
      expect(snapshot).toMatchObject({
        ok: true,
        conv,
        phraseTtlMs: PHRASE_TTL_MS,
        lines: [{ author: a.user.id, text: 'typing', seq: 3, cursor: 6 }],
        phrases: [{ author: a.user.id, text: 'said', at: expect.any(Number) }],
      });
      // The phrase keeps its original time: the client shows it only for what is left of its lifetime.
      expect(Date.now() - snapshot.phrases[0].at).toBeGreaterThan(0);
    });

    it(`phrases are gone ${PHRASE_TTL_MS} ms after they were said: not served, not kept`, async () => {
      const { b, conv, sa, sb } = await pair();
      const marker = `vanish-${Date.now()}`;
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: marker }],
        cursor: marker.length,
      });
      await next(sb, 'committed', 3000);
      expect(await redisContaining(marker)).not.toEqual([]);

      await sleep(PHRASE_TTL_MS + 200);
      const late = await connect(b.cookie);
      const snapshot = await ask(late, 'join', { conv });
      expect(snapshot.phrases).toEqual([]);
      expect(await redisContaining(marker)).toEqual([]);
    });

    it('nothing typed is ever written to the database', async () => {
      const { conv, sa, sb } = await pair();
      const marker = `never-stored-${Date.now()}`;
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: marker }],
        cursor: marker.length,
      });
      await next(sb, 'committed', 3000);
      expect(await databaseContaining(prisma, marker)).toEqual([]);
    });
  });

  describe('presence', () => {
    it('shows who has the conversation open', async () => {
      const a = await registerUser(app);
      const b = await registerUser(app);
      const conv = await openDirect(app, a.cookie, b.credentials.username);
      const sa = await connect(a.cookie);
      const first = await ask(sa, 'join', { conv });
      expect(first.here).toEqual([a.user.id]);

      const arrived = next(sa, 'presence');
      const sb = await connect(b.cookie);
      const second = await ask(sb, 'join', { conv });
      expect(await arrived).toEqual({ conv, user: b.user.id, here: true });
      expect(new Set(second.here)).toEqual(new Set([a.user.id, b.user.id]));

      const left = next(sa, 'presence');
      await ask(sb, 'leave', { conv });
      expect(await left).toEqual({ conv, user: b.user.id, here: false });

      // Presence is sent while the join is handled: listen before asking.
      const back = next(sa, 'presence');
      await ask(sb, 'join', { conv });
      expect(await back).toEqual({ conv, user: b.user.id, here: true });
      const gone = next(sa, 'presence');
      sb.close();
      expect(await gone).toEqual({ conv, user: b.user.id, here: false });
    });

    it('closing one of two tabs does not mark the user as gone', async () => {
      const { b, conv, sa, sb } = await pair();
      const tab2 = await connect(b.cookie);
      await ask(tab2, 'join', { conv });
      const events = collect(sa, 'presence');
      sb.close();
      await sleep(400); // past the presence grace (200 ms in tests)
      expect(events).toEqual([]);
    });

    it('someone who hides their online status is never shown', async () => {
      const a = await registerUser(app);
      const shy = await registerUser(app);
      await request(app.getHttpServer())
        .patch('/api/users/me/privacy')
        .set('Cookie', shy.cookie)
        .send({ showOnlineStatus: false })
        .expect(200);
      const conv = await openDirect(app, a.cookie, shy.credentials.username);
      const sa = await connect(a.cookie);
      await ask(sa, 'join', { conv });
      const events = collect(sa, 'presence');

      const ss = await connect(shy.cookie);
      await ask(ss, 'join', { conv });
      const snapshot = await ask(sa, 'join', { conv });
      expect(snapshot.here).toEqual([a.user.id]);
      ss.close();
      await sleep(200);
      expect(events).toEqual([]);
    });
  });
});
