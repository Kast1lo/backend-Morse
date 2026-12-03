import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../../src/generated/prisma/client.js';

/** A Prisma client on the test database, for setting up and inspecting data in tests. */
export function createTestPrisma(): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({ connectionString: process.env.DATABASE_URL! }),
  });
}

/** Empties every table, so each test file starts from a clean database. */
export async function resetDatabase(prisma: PrismaClient): Promise<void> {
  if (!new URL(process.env.DATABASE_URL!).pathname.endsWith('_test')) {
    throw new Error(
      'refusing to truncate a database that is not a *_test database',
    );
  }
  await prisma.$executeRawUnsafe('TRUNCATE TABLE "sessions", "users" CASCADE');
}

/** Clears test Redis (logical database 1): login-failure counters and the like. */
export async function resetRedis(): Promise<void> {
  if (new URL(process.env.REDIS_URL!).pathname !== '/1') {
    throw new Error(
      'refusing to flush a Redis database other than the test one (1)',
    );
  }
  const { Redis } = await import('ioredis');
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  redis.disconnect();
}
