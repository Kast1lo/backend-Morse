import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { connect } from 'node:net';
import { Client } from 'pg';

const root = join(__dirname, '..');

/** Sends one inline command over a raw socket: no client library, no retries, no hidden auth. */
function redisRaw(command: string): Promise<string> {
  const url = new URL(process.env.REDIS_URL!);
  return new Promise((resolve, reject) => {
    const socket = connect(Number(url.port), url.hostname, () =>
      socket.write(`${command}\r\n`),
    );
    socket.setTimeout(3000, () =>
      socket.destroy(new Error('redis did not answer')),
    );
    socket.once('data', (data) => {
      socket.end();
      resolve(data.toString());
    });
    socket.once('error', reject);
  });
}

describe('Local infrastructure security (e2e)', () => {
  it('Redis refuses clients without the password', async () => {
    expect(await redisRaw('PING')).toMatch(/^-NOAUTH/);
  });

  it('Redis refuses a wrong password', async () => {
    expect(await redisRaw('AUTH wrong-password')).toMatch(/^-WRONGPASS/);
  });

  it('Postgres refuses a wrong password', async () => {
    const url = new URL(process.env.DATABASE_URL!);
    url.password = 'wrong-password';
    const client = new Client({ connectionString: url.toString() });
    await expect(client.connect()).rejects.toThrow(
      /password authentication failed/,
    );
    await client.end().catch(() => undefined);
  });

  it('tests run on the separate test database', () => {
    const db = new URL(process.env.DATABASE_URL!).pathname.slice(1);
    expect(db).toMatch(/_test$/);
  });

  it('docker compose publishes ports on 127.0.0.1 only', () => {
    const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8');
    const published = [
      ...compose.matchAll(/^\s*-\s*['"]?([^'"\s]+:\d+)['"]?\s*$/gm),
    ]
      .map((m) => m[1])
      .filter((p) => /:\d+$/.test(p) && !p.startsWith('./'));
    expect(published.length).toBeGreaterThan(0);
    for (const port of published) {
      expect(port.startsWith('127.0.0.1:')).toBe(true);
    }
  });

  it('docker compose holds no literal secrets', () => {
    const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8');
    for (const line of compose.split('\n').filter((l) => /PASSWORD/.test(l))) {
      expect(line).toMatch(/\$\{|\$\$\{/);
    }
  });

  it('.env is ignored by git and .env.example holds no real secrets', () => {
    expect(() =>
      execFileSync('git', ['check-ignore', '-q', '.env'], {
        cwd: root,
        stdio: 'ignore',
      }),
    ).not.toThrow();

    const example = readFileSync(join(root, '.env.example'), 'utf8');
    const real = readFileSync(join(root, '.env'), 'utf8');
    const secrets = [
      ...real.matchAll(/^(?:POSTGRES_PASSWORD|REDIS_PASSWORD)=(.+)$/gm),
    ].map((m) => m[1]);
    for (const secret of secrets.filter((s) => s !== 'change-me')) {
      expect(example).not.toContain(secret);
    }
  });
});
