import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

// e2e tests run against the real Postgres and Redis from docker compose,
// but always on the separate test database, never on development data.
const envFile = join(__dirname, '..', '.env');
// Parsed by hand: Jest gives each test file its own process.env copy, which loadEnvFile would bypass.
if (existsSync(envFile)) {
  for (const [key, value] of Object.entries(
    parseEnv(readFileSync(envFile, 'utf8')),
  )) {
    process.env[key] ??= value;
  }
}

if (!process.env.TEST_DATABASE_URL) {
  throw new Error('TEST_DATABASE_URL is not set: copy .env.example to .env');
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
// Redis logical database 1 for tests (development uses 0), so tests may flush it freely.
const redisUrl = new URL(process.env.REDIS_URL!);
redisUrl.pathname = '/1';
process.env.REDIS_URL = redisUrl.toString();
// Files go to a separate bucket, created on first run.
process.env.S3_BUCKET = process.env.S3_TEST_BUCKET ?? 'morse-test';
// Auth limits high enough for the suites; tests of the limits themselves lower them.
process.env.AUTH_THROTTLE_LIMIT = '1000';
process.env.UPLOAD_THROTTLE_LIMIT = '1000';
// Short presence grace so the suites wait less; its own tests set what they need.
process.env.LIVE_PRESENCE_GRACE_MS = '200';
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'silent';
process.env.CORS_ORIGINS = 'http://localhost:4400';
process.env.TRUST_PROXY = '0';
