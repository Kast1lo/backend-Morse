import { Controller, Get, Inject } from '@nestjs/common';
import {
  HealthCheck,
  HealthCheckService,
  HealthIndicatorService,
} from '@nestjs/terminus';
import { SkipThrottle } from '@nestjs/throttler';
import { Public } from '@nestjs/authentication';
import type { Redis } from 'ioredis';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.constants';
import { StorageService } from '../storage/storage.service';

/**
 * Liveness: the process is up. Readiness: its dependencies answer.
 * A failed check reports only "down": connection errors (hosts, ports, users) never reach the client.
 */
@Public()
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly health: HealthCheckService,
    private readonly indicator: HealthIndicatorService,
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly storage: StorageService,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  @Get('ready')
  @HealthCheck()
  ready() {
    return this.health.check([
      () => this.probe('database', () => this.prisma.ping()),
      () =>
        this.probe('redis', async () => {
          await this.redis.ping();
        }),
      () => this.probe('storage', () => this.storage.ping()),
    ]);
  }

  private async probe<const K extends string>(key: K, fn: () => Promise<void>) {
    const session = this.indicator.check(key);
    try {
      await withTimeout(fn(), 2000);
      return session.up();
    } catch {
      return session.down();
    }
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
