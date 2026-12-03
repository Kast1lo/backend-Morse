import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import type { Socket } from 'socket.io-client';
import { loginBody, registerUser, sessionCookie } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';
import {
  ask,
  collect,
  connectLive,
  disconnected,
  listen,
  openDirect,
  sleep,
} from './utils/live';

const RECHECK_MS = 300;
const MAX_SOCKETS = 3;

describe('Live typing security (e2e)', () => {
  let app: NestExpressApplication;
  let url: string;
  const sockets: Socket[] = [];
  const http = () => request(app.getHttpServer());

  const connect = async (cookie: string) => {
    const socket = await connectLive(url, { cookie });
    sockets.push(socket);
    return socket;
  };
  const refusal = (options: Parameters<typeof connectLive>[1]) =>
    connectLive(url, options).then(
      (socket) => {
        sockets.push(socket);
        return 'connected';
      },
      (error: Error) => error.message,
    );

  async function pair() {
    const a = await registerUser(app);
    const b = await registerUser(app);
    const conv = await openDirect(app, a.cookie, b.credentials.username);
    const sa = await connect(a.cookie);
    const sb = await connect(b.cookie);
    await ask(sa, 'join', { conv });
    await ask(sb, 'join', { conv });
    return { a, b, conv, sa, sb };
  }

  beforeAll(async () => {
    const prisma = createTestPrisma();
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await resetRedis();
    app = await createTestApp({
      env: {
        LIVE_AUTH_RECHECK_MS: String(RECHECK_MS),
        LIVE_MAX_SOCKETS_PER_USER: String(MAX_SOCKETS),
        LIVE_COMMIT_IDLE_MS: '400',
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
  });

  describe('connecting', () => {
    it('without a session cookie: refused before connecting', async () => {
      expect(await refusal({})).toBe('unauthorized');
    });

    it('with a forged or expired cookie: refused', async () => {
      expect(await refusal({ cookie: '__Host-sid=forged-token-value' })).toBe(
        'unauthorized',
      );
    });

    it.each([
      ['another site (cross-site WebSocket hijacking)', 'https://evil.example'],
      ['a look-alike origin', 'http://localhost:4400.evil.example'],
      ['no Origin header', null],
    ])('from %s: refused even with a valid cookie', async (_name, origin) => {
      const { cookie } = await registerUser(app);
      expect(await refusal({ cookie, origin })).not.toBe('connected');
    });

    it('HTTP long-polling is not offered (it would bypass CSRF protection)', async () => {
      const { cookie } = await registerUser(app);
      expect(await refusal({ cookie, transports: ['polling'] })).not.toBe(
        'connected',
      );
    });

    it(`at most ${MAX_SOCKETS} connections per user`, async () => {
      const { cookie } = await registerUser(app);
      for (let i = 0; i < MAX_SOCKETS; i++) await connect(cookie);
      expect(await refusal({ cookie })).toBe('too_many_connections');
      // Closing one frees a place.
      sockets.pop()!.close();
      await sleep(100);
      expect(await refusal({ cookie })).toBe('connected');
    });
  });

  describe('conversations are private', () => {
    it("cannot join someone else's conversation, which answers like a missing one", async () => {
      const { conv } = await pair();
      const outsider = await registerUser(app);
      const so = await connect(outsider.cookie);
      expect(await ask(so, 'join', { conv })).toEqual({ error: 'not_found' });
      expect(
        await ask(so, 'join', { conv: '0192f3a4-5b6c-7d8e-9f01-23456789abcd' }),
      ).toEqual({ error: 'not_found' });
    });

    it('an outsider receives nothing that is typed', async () => {
      const { conv, sa } = await pair();
      const outsider = await registerUser(app);
      const so = await connect(outsider.cookie);
      await ask(so, 'join', { conv });
      const typed = collect(so, 'typed');
      const committed = collect(so, 'committed');
      const presence = collect(so, 'presence');
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'secret' }],
        cursor: 6,
      });
      await sleep(700);
      expect([typed, committed, presence]).toEqual([[], [], []]);
    });

    it('cannot type into a conversation without joining it', async () => {
      const { conv } = await pair();
      const outsider = await registerUser(app);
      const so = await connect(outsider.cookie);
      expect(
        await ask(so, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'x' }],
          cursor: 1,
        }),
      ).toEqual({ error: 'not_joined' });
    });

    it('nobody can type as someone else: the author is always the signed-in user', async () => {
      const { a, b, conv, sa, sb } = await pair();
      const typed = collect(sa, 'typed');
      expect(
        await ask(sb, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'I am A' }],
          cursor: 6,
          author: a.user.id,
        }),
      ).toEqual({ error: 'invalid' });
      await ask(sb, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'hi' }],
        cursor: 2,
      });
      await sleep(100);
      expect(typed.map((t) => t.author)).toEqual([b.user.id]);
    });
  });

  describe('hostile input', () => {
    it.each([
      ['a bidi override (text displayed in a different order)', 'abc\u202Edef'],
      ['a terminal escape', '\u001B[31mred'],
      ['a null byte', 'a\u0000b'],
      ['half an emoji', '\uD83D'],
    ])(
      'refuses %s, and nothing reaches the other person',
      async (_name, insert) => {
        const { conv, sa, sb } = await pair();
        const typed = collect(sb, 'typed');
        expect(
          await ask(sa, 'type', {
            conv,
            seq: 1,
            ops: [{ at: 0, insert }],
            cursor: 1,
          }),
        ).toEqual({ error: 'rejected' });
        await sleep(100);
        expect(typed).toEqual([]);
      },
    );

    it('refuses edits outside the line and a line over 4000 characters', async () => {
      const { conv, sa } = await pair();
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 5, insert: 'x' }],
          cursor: 6,
        }),
      ).toEqual({ error: 'rejected' });
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, delete: 1 }],
          cursor: 0,
        }),
      ).toEqual({ error: 'rejected' });
      await ask(sa, 'type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'x'.repeat(4000) }],
        cursor: 4000,
      });
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 2,
          ops: [{ at: 4000, insert: 'y' }],
          cursor: 4001,
        }),
      ).toEqual({ error: 'invalid' });
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 2,
          ops: [{ at: 3999, insert: 'y' }],
          cursor: 4000,
        }),
      ).toEqual({ error: 'rejected' });
    });

    it('a cursor beyond the text is refused', async () => {
      const { conv, sa } = await pair();
      expect(
        await ask(sa, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'ab' }],
          cursor: 3,
        }),
      ).toEqual({ error: 'rejected' });
    });

    it.each([
      ['a string', 'hello'],
      ['null', null],
      ['an array', [1, 2]],
      ['a huge number', 1e308],
    ])(
      'a payload that is %s is refused without harm',
      async (_name, payload) => {
        const { sa } = await pair();
        expect(await ask(sa, 'type', payload)).toEqual({ error: 'invalid' });
        expect(await ask(sa, 'join', payload)).toEqual({ error: 'invalid' });
        expect(sa.connected).toBe(true);
      },
    );

    it('an oversized frame (over 16 KB) cuts the connection', async () => {
      const { conv, sa } = await pair();
      const gone = disconnected(sa);
      sa.emit('type', {
        conv,
        seq: 1,
        ops: [{ at: 0, insert: 'x'.repeat(20_000) }],
        cursor: 0,
      });
      await gone;
    });

    it('a socket that keeps sending garbage is cut off', async () => {
      const { sa } = await pair();
      const gone = disconnected(sa);
      for (let i = 0; i < 25; i++) sa.emit('type', { nonsense: i });
      await gone;
    });

    it('flooding is limited per socket and does not affect others', async () => {
      const { conv, sa, sb } = await pair();
      const answers = await Promise.all(
        Array.from({ length: 80 }, () =>
          ask(sa, 'type', { conv, seq: 1, ops: [], cursor: 0 }).catch(() => ({
            error: 'disconnected',
          })),
        ),
      );
      expect(
        answers.some(
          (a) => a.error === 'rate_limited' || a.error === 'disconnected',
        ),
      ).toBe(true);
      // The other person is not slowed down.
      expect(
        await ask(sb, 'type', {
          conv,
          seq: 1,
          ops: [{ at: 0, insert: 'ok' }],
          cursor: 2,
        }),
      ).toEqual({ ok: true, seq: 1 });
    });

    it('unknown events are ignored', async () => {
      const { sa } = await pair();
      sa.emit('admin', { drop: 'everything' });
      sa.emit('__proto__', {});
      await sleep(100);
      expect(sa.connected).toBe(true);
    });
  });

  describe('a socket ends with its session', () => {
    it('sign out: cut at once', async () => {
      const { cookie } = await registerUser(app);
      const socket = await connect(cookie);
      const gone = disconnected(socket, RECHECK_MS / 2);
      await http().post('/api/auth/logout').set('Cookie', cookie).expect(204);
      await gone;
    });

    it('"sign out everywhere": every socket of the user is cut', async () => {
      const { cookie, credentials } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );
      const s1 = await connect(cookie);
      const s2 = await connect(other);
      const gone = Promise.all([disconnected(s1), disconnected(s2)]);
      await http()
        .post('/api/auth/logout-all')
        .set('Cookie', cookie)
        .expect(204);
      await gone;
    });

    it('a session revoked from another device: its socket is cut, others stay', async () => {
      const { cookie, credentials } = await registerUser(app);
      const laptop = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );
      const phoneSocket = await connect(cookie);
      const laptopSocket = await connect(laptop);
      const list = await http().get('/api/auth/sessions').set('Cookie', cookie);
      const laptopId = list.body.sessions.find(
        (s: { current: boolean }) => !s.current,
      ).id;

      const gone = disconnected(laptopSocket);
      await http()
        .delete(`/api/auth/sessions/${laptopId}`)
        .set('Cookie', cookie)
        .expect(204);
      await gone;
      await sleep(RECHECK_MS * 2);
      expect(phoneSocket.connected).toBe(true);
    });

    it('password change: sockets of other sessions are cut within the recheck interval', async () => {
      const { cookie, credentials } = await registerUser(app);
      const other = sessionCookie(
        await http().post('/api/auth/login').send(loginBody(credentials)),
      );
      const otherSocket = await connect(other);
      const gone = disconnected(otherSocket, RECHECK_MS * 4);
      await http()
        .post('/api/auth/password')
        .set('Cookie', cookie)
        .send({
          currentPassword: credentials.password,
          newPassword: 'another long password',
        })
        .expect(204);
      await gone;
    });

    it('account deleted: cut, and the cookie no longer connects', async () => {
      const { cookie, credentials } = await registerUser(app);
      const socket = await connect(cookie);
      const gone = disconnected(socket, RECHECK_MS * 4);
      await http()
        .post('/api/auth/delete-account')
        .set('Cookie', cookie)
        .send({ password: credentials.password })
        .expect(204);
      await gone;
      expect(await refusal({ cookie })).toBe('unauthorized');
    });
  });
});
