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
  await prisma.$executeRawUnsafe(
    'TRUNCATE TABLE "conversation_members", "conversations", "sessions", "users" CASCADE',
  );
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

/** Every key and value in test Redis that contains `needle`: proves typed text is really gone. */
export async function redisContaining(needle: string): Promise<string[]> {
  const { Redis } = await import('ioredis');
  const redis = new Redis(process.env.REDIS_URL!);
  try {
    const found: string[] = [];
    for (const key of await redis.keys('*')) {
      const type = await redis.type(key);
      const values =
        type === 'string'
          ? [await redis.get(key)]
          : type === 'hash'
            ? Object.values(await redis.hgetall(key))
            : type === 'zset'
              ? await redis.zrange(key, 0, -1)
              : type === 'list'
                ? await redis.lrange(key, 0, -1)
                : [];
      if (key.includes(needle) || values.some((v) => v?.includes(needle))) {
        found.push(key);
      }
    }
    return found;
  } finally {
    redis.disconnect();
  }
}

/** Tables (and rows) in the test database whose content contains `needle`. */
export async function databaseContaining(
  prisma: PrismaClient,
  needle: string,
): Promise<string[]> {
  const tables = await prisma.$queryRawUnsafe<{ tablename: string }[]>(
    "SELECT tablename FROM pg_tables WHERE schemaname = 'public'",
  );
  const found: string[] = [];
  for (const { tablename } of tables) {
    const [{ count }] = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
      `SELECT count(*) AS count FROM "${tablename}" t WHERE t::text LIKE $1`,
      `%${needle}%`,
    );
    if (count > 0n) found.push(tablename);
  }
  return found;
}
