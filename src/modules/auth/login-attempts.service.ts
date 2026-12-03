import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Redis } from 'ioredis';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { REDIS } from '../../core/redis/redis.constants';
import { normalizeEmail } from '../users/users.service';

/**
 * Per-account brute-force protection, on top of the per-IP throttler: after LOGIN_MAX_FAILURES wrong
 * passwords for one email, every sign-in to it is refused for LOGIN_LOCK_SEC, from any IP.
 * Counts any email, registered or not, so a lock does not reveal whether an account exists.
 * Keys hold a hash of the email, never the email itself.
 */
@Injectable()
export class LoginAttemptsService {
  private readonly max: number;
  private readonly lockSec: number;

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.max = config.get('LOGIN_MAX_FAILURES', { infer: true });
    this.lockSec = config.get('LOGIN_LOCK_SEC', { infer: true });
  }

  async isLocked(email: string): Promise<boolean> {
    const failures = Number(await this.redis.get(this.key(email)));
    return failures >= this.max;
  }

  async recordFailure(email: string): Promise<void> {
    const key = this.key(email);
    // The window starts at the first failure and is not extended by later ones.
    await this.redis.multi().incr(key).expire(key, this.lockSec, 'NX').exec();
  }

  async reset(email: string): Promise<void> {
    await this.redis.del(this.key(email));
  }

  private key(email: string): string {
    const hash = createHash('sha256')
      .update(normalizeEmail(email))
      .digest('hex');
    return `auth:login-failures:${hash}`;
  }
}
