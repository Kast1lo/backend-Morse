import { randomBytes } from 'node:crypto';
import {
  ERRORS,
  type Lock,
  type Locker,
  type RequestRelease,
} from '@tus/utils';
import type { Redis } from 'ioredis';

const UNLOCK = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`;
const RENEW = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) end
return 0`;

/**
 * tus upload locks shared by every server: two requests for the same upload (a client resuming
 * while its previous request is still running, maybe on another server) never write at once.
 * A held lock is renewed while its request runs, and expires on its own if a server dies.
 */
export class RedisLocker implements Locker {
  /** Requests holding a lock on this server, to ask them to finish early. */
  readonly local = new Map<string, RequestRelease>();

  constructor(
    readonly redis: Redis,
    readonly options = { ttlMs: 30_000, waitMs: 10_000, retryMs: 100 },
  ) {}

  newLock(id: string): Lock {
    return new RedisLock(this, `morse:tus-lock:${id}`, id);
  }
}

class RedisLock implements Lock {
  private token = randomBytes(16).toString('hex');
  private renewal?: NodeJS.Timeout;

  constructor(
    private readonly locker: RedisLocker,
    private readonly key: string,
    private readonly id: string,
  ) {}

  async lock(
    signal: AbortSignal,
    requestRelease: RequestRelease,
  ): Promise<void> {
    const { redis, options, local } = this.locker;
    const deadline = Date.now() + options.waitMs;
    for (;;) {
      const ok = await redis.set(
        this.key,
        this.token,
        'PX',
        options.ttlMs,
        'NX',
      );
      if (ok === 'OK') {
        local.set(this.id, requestRelease);
        this.renewal = setInterval(() => {
          void redis
            .eval(RENEW, 1, this.key, this.token, options.ttlMs)
            .catch(() => undefined);
        }, options.ttlMs / 3);
        this.renewal.unref();
        return;
      }
      // Held here: ask that request to wrap up (the client has moved on to a new one).
      await local.get(this.id)?.();
      if (signal.aborted || Date.now() > deadline)
        throw ERRORS.ERR_LOCK_TIMEOUT;
      await new Promise((r) => setTimeout(r, options.retryMs));
    }
  }

  async unlock(): Promise<void> {
    clearInterval(this.renewal);
    this.locker.local.delete(this.id);
    await this.locker.redis.eval(UNLOCK, 1, this.key, this.token);
  }
}
