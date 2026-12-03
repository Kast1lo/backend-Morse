import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { LiveStateService } from '../src/modules/live/live-state.service';
import { resetRedis } from './utils/database';

describe('Live line state in Redis (e2e)', () => {
  let redisA: Redis;
  let redisB: Redis;
  /** Two server instances, each with its own Redis connection. */
  let serverA: LiveStateService;
  let serverB: LiveStateService;

  beforeAll(async () => {
    await resetRedis();
    redisA = new Redis(process.env.REDIS_URL!);
    redisB = new Redis(process.env.REDIS_URL!);
    serverA = new LiveStateService(redisA);
    serverB = new LiveStateService(redisB);
  });

  afterAll(() => {
    redisA.disconnect();
    redisB.disconnect();
  });

  const write = (
    s: LiveStateService,
    conv: string,
    user: string,
    expectedSeq: number,
    text: string,
    now: number,
  ) =>
    s.write(
      conv,
      user,
      { expectedSeq, seq: expectedSeq + 1, text, cursor: text.length },
      true,
      now,
    );

  it('a missing line reads as empty with seq 0', async () => {
    expect(await serverA.getLine(randomUUID(), 'u1')).toEqual({
      author: 'u1',
      text: '',
      seq: 0,
      cursor: 0,
    });
  });

  it('compare-and-set: of two writes based on the same seq, exactly one lands', async () => {
    const conv = randomUUID();
    const results = await Promise.all([
      write(serverA, conv, 'u1', 0, 'from A', 1000),
      write(serverB, conv, 'u1', 0, 'from B', 1000),
    ]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const loser = results.find((r) => !r.ok) as { current: { seq: number } };
    expect(loser.current.seq).toBe(1);
  });

  it('every idle line is committed exactly once, even with two servers sweeping at once', async () => {
    const lines = Array.from({ length: 30 }, () => ({
      conv: randomUUID(),
      user: randomUUID(),
    }));
    for (const [i, { conv, user }] of lines.entries()) {
      await write(serverA, conv, user, 0, `line ${i}`, 1000);
    }
    const [fromA, fromB] = await Promise.all([
      serverA.commitIdle(20_000, 10_000, 30_000),
      serverB.commitIdle(20_000, 10_000, 30_000),
    ]);
    // Only this test's lines (earlier tests may have left idle lines behind).
    const ours = new Set<string>(lines.map((l) => l.conv));
    const all = [...fromA, ...fromB].filter((c) => ours.has(c.conv));
    expect(all).toHaveLength(30);
    expect(new Set(all.map((c) => c.conv)).size).toBe(30);
    for (const { conv, user } of lines) {
      expect(await serverA.getLine(conv, user)).toMatchObject({
        text: '',
        seq: 2,
      });
    }
  });

  it('a line typed into recently is not committed yet', async () => {
    const conv = randomUUID();
    await write(serverA, conv, 'u1', 0, 'still typing', 15_000);
    const committed = await serverA.commitIdle(20_000, 10_000, 30_000);
    expect(committed.map((c) => c.conv)).not.toContain(conv);
  });

  it('a write based on the line before a commit is refused (the commit moved seq on)', async () => {
    const conv = randomUUID();
    await write(serverA, conv, 'u1', 0, 'hello', 1000);
    await serverA.commitIdle(20_000, 10_000, 30_000);
    const late = await write(serverA, conv, 'u1', 1, 'hello world', 20_001);
    expect(late).toMatchObject({ ok: false, current: { text: '', seq: 2 } });
  });

  it('phrases are served only within their lifetime', async () => {
    const conv = randomUUID();
    await write(serverA, conv, 'u1', 0, 'said', 1000);
    await serverA.commitIdle(20_000, 10_000, 30_000);
    expect(
      (await serverA.snapshot(conv, ['u1'], 49_999, 30_000)).phrases,
    ).toHaveLength(1);
    expect(
      (await serverA.snapshot(conv, ['u1'], 50_001, 30_000)).phrases,
    ).toEqual([]);
  });

  it('text with quotes, backslashes and emoji survives the Lua round trip', async () => {
    const conv = randomUUID();
    const text = 'he said "hi" \\o/ \u{1F600} {"json":true} ]] --';
    await write(serverA, conv, 'u1', 0, text, 1000);
    const [committed] = (
      await serverA.commitIdle(20_000, 10_000, 30_000)
    ).filter((c) => c.conv === conv);
    expect(committed.phrase.text).toBe(text);
    expect(
      (await serverA.snapshot(conv, ['u1'], 20_000, 30_000)).phrases[0].text,
    ).toBe(text);
  });
});
