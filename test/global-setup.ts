import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

/** Brings the test database up to date with the migrations before any e2e test runs. */
export default function globalSetup(): void {
  const root = join(__dirname, '..');
  const envFile = join(root, '.env');
  const fileEnv = existsSync(envFile)
    ? parseEnv(readFileSync(envFile, 'utf8'))
    : {};
  const url = process.env.TEST_DATABASE_URL ?? fileEnv.TEST_DATABASE_URL;
  if (!url)
    throw new Error('TEST_DATABASE_URL is not set: copy .env.example to .env');

  execFileSync('npx', ['prisma', 'migrate', 'deploy'], {
    cwd: root,
    env: { ...process.env, ...fileEnv, DATABASE_URL: url },
    stdio: 'pipe',
  });
}
