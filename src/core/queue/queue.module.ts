import { BullModule } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { EnvironmentVariables } from '../config/env.validation';

/** Connection settings for BullMQ from REDIS_URL (BullMQ opens its own connections). */
export function bullConnection(redisUrl: string) {
  const url = new URL(redisUrl);
  return {
    host: url.hostname,
    port: Number(url.port || 6379),
    username: url.username ? decodeURIComponent(url.username) : undefined,
    password: url.password ? decodeURIComponent(url.password) : undefined,
    db: Number(url.pathname.slice(1) || 0),
    tls: url.protocol === 'rediss:' ? {} : undefined,
    // Workers wait for Redis instead of failing their blocking commands.
    maxRetriesPerRequest: null,
  };
}

/**
 * Background jobs (BullMQ on the same Redis): file checks, previews, link pages, deleting
 * storage objects. Any server may run any job; Redis hands each job to one of them.
 */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        connection: bullConnection(config.get('REDIS_URL', { infer: true })),
        prefix: 'morse:jobs',
        defaultJobOptions: {
          attempts: 3,
          backoff: { type: 'exponential', delay: 2000 },
          removeOnComplete: 1000,
          removeOnFail: 1000,
        },
      }),
    }),
  ],
})
export class QueueModule {}
