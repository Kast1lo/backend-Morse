import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { LoggerModule } from 'nestjs-pino';
import {
  validateEnv,
  type EnvironmentVariables,
} from './config/env.validation';
import { buildLoggerParams } from './config/logger.config';
import { HealthModule } from './health/health.module';
import { PrismaModule } from './prisma/prisma.module';
import { QueueModule } from './queue/queue.module';
import { RedisModule } from './redis/redis.module';
import { StorageModule } from './storage/storage.module';
import { notAuthRateLimited } from './throttle/auth-rate-limit.decorator';
import { notUploadRateLimited } from './throttle/upload-rate-limit.decorator';

/**
 * Infrastructure shared by every feature: configuration, logging, rate limiting,
 * database, Redis, background jobs, file storage and health checks. Features live in src/modules.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      validate: validateEnv,
    }),
    LoggerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) =>
        buildLoggerParams({
          LOG_LEVEL: config.get('LOG_LEVEL', { infer: true }),
          NODE_ENV: config.get('NODE_ENV', { infer: true }),
        }),
    }),
    ThrottlerModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        throttlers: [
          {
            name: 'default',
            ttl: config.get('THROTTLE_TTL_MS', { infer: true }),
            limit: config.get('THROTTLE_LIMIT', { infer: true }),
            // HTTP only: WebSocket messages have no IP here, and the live gateway limits each socket itself.
            skipIf: (context) => context.getType() !== 'http',
          },
          {
            name: 'auth',
            ttl: config.get('AUTH_THROTTLE_TTL_MS', { infer: true }),
            limit: config.get('AUTH_THROTTLE_LIMIT', { infer: true }),
            skipIf: notAuthRateLimited,
            // One bucket per IP for all password routes, so guesses can't be spread across them.
            generateKey: (_context, tracker, name) => `${name}:${tracker}`,
          },
          {
            name: 'upload',
            ttl: config.get('UPLOAD_THROTTLE_TTL_MS', { infer: true }),
            limit: config.get('UPLOAD_THROTTLE_LIMIT', { infer: true }),
            skipIf: notUploadRateLimited,
          },
        ],
      }),
    }),
    PrismaModule,
    RedisModule,
    QueueModule,
    StorageModule,
    HealthModule,
  ],
  providers: [{ provide: APP_GUARD, useClass: ThrottlerGuard }],
})
export class CoreModule {}
