import { NodeEnv, validateEnv } from './env.validation';

const valid = {
  NODE_ENV: 'development',
  PORT: '4200',
  CORS_ORIGINS: 'http://localhost:4400',
  DATABASE_URL: 'postgresql://morse:secret-password@localhost:5432/morse',
  REDIS_URL: 'redis://:secret-password@localhost:6379',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'morse',
  S3_ACCESS_KEY: 'morse-key',
  S3_SECRET_KEY: 'secret-password',
};

function errorOf(fn: () => unknown): Error {
  try {
    fn();
  } catch (e) {
    return e as Error;
  }
  throw new Error('expected the call to throw');
}

describe('validateEnv', () => {
  it('accepts a minimal valid config and applies defaults', () => {
    const env = validateEnv(valid);
    expect(env.PORT).toBe(4200);
    expect(env.NODE_ENV).toBe(NodeEnv.Development);
    expect(env.CORS_ORIGINS).toEqual(['http://localhost:4400']);
    expect(env.TRUST_PROXY).toBe(0);
    expect(env.BODY_LIMIT).toBe('100kb');
    expect(env.THROTTLE_LIMIT).toBe(100);
  });

  it('parses a comma-separated origin list', () => {
    const env = validateEnv({
      ...valid,
      CORS_ORIGINS: 'http://localhost:4400, http://127.0.0.1:4400',
    });
    expect(env.CORS_ORIGINS).toEqual([
      'http://localhost:4400',
      'http://127.0.0.1:4400',
    ]);
  });

  it.each(['DATABASE_URL', 'REDIS_URL', 'CORS_ORIGINS'])(
    'fails when %s is missing',
    (key) => {
      const config: Record<string, unknown> = { ...valid };
      delete config[key];
      expect(() => validateEnv(config)).toThrow(key);
    },
  );

  it.each([
    ['PORT', '0'],
    ['PORT', '70000'],
    ['PORT', 'abc'],
    ['NODE_ENV', 'staging'],
    ['LOG_LEVEL', 'verbose'],
    ['BODY_LIMIT', 'unlimited'],
    ['THROTTLE_LIMIT', '0'],
    ['THROTTLE_TTL_MS', '10'],
    ['TRUST_PROXY', '-1'],
    ['TRUST_PROXY', 'true'],
    ['SESSION_ABSOLUTE_TTL_DAYS', '0'],
    ['SESSION_ABSOLUTE_TTL_DAYS', '365'],
    ['SESSION_IDLE_TTL_DAYS', '0'],
    ['LOGIN_MAX_FAILURES', '0'],
    ['LOGIN_LOCK_SEC', '1'],
    ['AUTH_THROTTLE_LIMIT', '0'],
    ['DATABASE_URL', 'mysql://u:p@localhost/db'],
    ['REDIS_URL', 'http://localhost:6379'],
    ['LIVE_COMMIT_IDLE_MS', '0'],
    ['LIVE_SWEEP_MS', '1'],
    ['LIVE_MAX_SOCKETS_PER_USER', '0'],
  ])('rejects %s=%s', (key, value) => {
    expect(() => validateEnv({ ...valid, [key]: value })).toThrow(key);
  });

  it('applies auth defaults', () => {
    const env = validateEnv(valid);
    expect(env.SESSION_ABSOLUTE_TTL_DAYS).toBe(30);
    expect(env.SESSION_IDLE_TTL_DAYS).toBe(7);
    expect(env.LOGIN_MAX_FAILURES).toBe(5);
    expect(env.AUTH_THROTTLE_LIMIT).toBe(10);
  });

  it('applies live typing defaults: commit after 10 s, phrases gone after 30 s', () => {
    const env = validateEnv(valid);
    expect(env.LIVE_COMMIT_IDLE_MS).toBe(10_000);
    expect(env.LIVE_PHRASE_TTL_MS).toBe(30_000);
  });

  it('refuses an idle timeout longer than the absolute one', () => {
    expect(() =>
      validateEnv({
        ...valid,
        SESSION_ABSOLUTE_TTL_DAYS: '7',
        SESSION_IDLE_TTL_DAYS: '14',
      }),
    ).toThrow('SESSION_IDLE_TTL_DAYS');
  });

  describe('security', () => {
    it('never accepts a wildcard CORS origin', () => {
      expect(() => validateEnv({ ...valid, CORS_ORIGINS: '*' })).toThrow(
        'CORS_ORIGINS',
      );
    });

    it('rejects origins with a path or trailing slash (they would silently never match)', () => {
      expect(() =>
        validateEnv({ ...valid, CORS_ORIGINS: 'http://localhost:4400/' }),
      ).toThrow('bare origin');
      expect(() =>
        validateEnv({ ...valid, CORS_ORIGINS: 'http://localhost:4400/app' }),
      ).toThrow('bare origin');
    });

    it('rejects non-http origins', () => {
      expect(() =>
        validateEnv({ ...valid, CORS_ORIGINS: 'javascript:alert(1)' }),
      ).toThrow('CORS_ORIGINS');
    });

    it('requires https origins in production', () => {
      expect(() => validateEnv({ ...valid, NODE_ENV: 'production' })).toThrow(
        'https',
      );
      expect(
        validateEnv({
          ...valid,
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://morse.example',
          S3_ENDPOINT: 'https://s3.example',
        }).CORS_ORIGINS,
      ).toEqual(['https://morse.example']);
    });

    it('requires https storage in production', () => {
      expect(() =>
        validateEnv({
          ...valid,
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://morse.example',
        }),
      ).toThrow('production storage must use https');
    });

    it('link previews may reach loopback in tests, never in production', () => {
      expect(
        validateEnv({ ...valid, LINK_PREVIEW_ALLOW_LOOPBACK: 'true' })
          .LINK_PREVIEW_ALLOW_LOOPBACK,
      ).toBe(true);
      expect(validateEnv(valid).LINK_PREVIEW_ALLOW_LOOPBACK).toBe(false);
      expect(() =>
        validateEnv({
          ...valid,
          NODE_ENV: 'production',
          CORS_ORIGINS: 'https://morse.example',
          S3_ENDPOINT: 'https://s3.example',
          LINK_PREVIEW_ALLOW_LOOPBACK: 'true',
        }),
      ).toThrow('LINK_PREVIEW_ALLOW_LOOPBACK');
    });

    it.each([
      ['STORAGE_QUOTA_FREE_MB', '0'],
      ['STORAGE_QUOTA_PRO_MB', 'lots'],
      ['UPLOAD_EXPIRE_HOURS', '0'],
    ])('rejects materials setting %s=%s', (key, value) => {
      expect(() => validateEnv({ ...valid, [key]: value })).toThrow(key);
    });

    it.each([
      ['S3_BUCKET', 'Morse_Bucket'],
      ['S3_BUCKET', 'ab'],
      ['S3_SECRET_KEY', 'short'],
      ['S3_ENDPOINT', 'ftp://s3.example'],
    ])('rejects storage setting %s=%s', (key, value) => {
      expect(() => validateEnv({ ...valid, [key]: value })).toThrow(key);
    });

    it('does not reveal secret values in the error message', () => {
      const portError = errorOf(() => validateEnv({ ...valid, PORT: 'abc' }));
      expect(portError.message).not.toContain('secret-password');

      const urlError = errorOf(() =>
        validateEnv({
          ...valid,
          DATABASE_URL: 'not-a-url-but-secret-password',
        }),
      );
      expect(urlError.message).toContain('DATABASE_URL');
      expect(urlError.message).not.toContain('secret-password');
    });
  });
});
