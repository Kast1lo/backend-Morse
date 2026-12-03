import { Redis } from 'ioredis';
import { RedisLocker } from '../src/modules/materials/redis-locker';
import { resetRedis } from './utils/database';
import { sleep } from './utils/live';

/** The tus upload lock, on real Redis: one writer per upload, across servers. */
describe('RedisLocker (e2e)', () => {
  let redis: Redis;
  const never = new AbortController().signal;

  beforeAll(async () => {
    await resetRedis();
    redis = new Redis(process.env.REDIS_URL!);
  });

  afterAll(async () => {
    await redis.quit();
  });

  it('a second lock waits until the first is released', async () => {
    const a = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 3000,
      retryMs: 20,
    });
    const b = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 3000,
      retryMs: 20,
    }); // another server
    const first = a.newLock('u1');
    await first.lock(never, () => undefined);
    let got = false;
    const second = b.newLock('u1');
    const waiting = second
      .lock(never, () => undefined)
      .then(() => (got = true));
    await sleep(150);
    expect(got).toBe(false);
    await first.unlock();
    await waiting;
    expect(got).toBe(true);
    await second.unlock();
  });

  it('gives up after the wait time; different uploads never block each other', async () => {
    const locker = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 200,
      retryMs: 20,
    });
    const held = locker.newLock('u2');
    await held.lock(never, () => undefined);
    const other = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 200,
      retryMs: 20,
    });
    await expect(
      other.newLock('u2').lock(never, () => undefined),
    ).rejects.toMatchObject({
      status_code: 500,
    });
    const free = other.newLock('u3');
    await free.lock(never, () => undefined);
    await free.unlock();
    await held.unlock();
  });

  it('on the same server, the holder is asked to finish early', async () => {
    const locker = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 2000,
      retryMs: 20,
    });
    const held = locker.newLock('u4');
    const release = jest.fn(async () => {
      await held.unlock();
    });
    await held.lock(never, release);
    const next = locker.newLock('u4');
    await next.lock(never, () => undefined);
    expect(release).toHaveBeenCalled();
    await next.unlock();
  });

  it("a lock left by a dead server expires; unlock never frees someone else's lock", async () => {
    const dead = new RedisLocker(redis, {
      ttlMs: 150,
      waitMs: 1000,
      retryMs: 20,
    });
    const abandoned = dead.newLock('u5');
    await abandoned.lock(never, () => undefined);
    // The server died: its renewal timer is gone.
    clearInterval(
      (abandoned as unknown as { renewal: NodeJS.Timeout }).renewal,
    );
    const alive = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 2000,
      retryMs: 20,
    });
    const taken = alive.newLock('u5');
    await taken.lock(never, () => undefined);
    await abandoned.unlock(); // late unlock of the old token
    const third = new RedisLocker(redis, {
      ttlMs: 5000,
      waitMs: 150,
      retryMs: 20,
    });
    await expect(
      third.newLock('u5').lock(never, () => undefined),
    ).rejects.toBeDefined();
    await taken.unlock();
  });
});
