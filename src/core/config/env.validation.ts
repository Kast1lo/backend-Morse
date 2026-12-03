import { plainToInstance, Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsString,
  IsUrl,
  Matches,
  Max,
  Min,
  validateSync,
} from 'class-validator';

export enum NodeEnv {
  Development = 'development',
  Test = 'test',
  Production = 'production',
}

const LOG_LEVELS = [
  'fatal',
  'error',
  'warn',
  'info',
  'debug',
  'trace',
  'silent',
] as const;
export type LogLevel = (typeof LOG_LEVELS)[number];

const toInt = ({ value }: { value: unknown }) =>
  typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

const toList = ({ value }: { value: unknown }) =>
  typeof value === 'string'
    ? value
        .split(',')
        .map((v) => v.trim())
        .filter(Boolean)
    : value;

/** Every environment variable the app reads. Anything else in process.env is ignored. */
export class EnvironmentVariables {
  @IsEnum(NodeEnv)
  NODE_ENV: NodeEnv = NodeEnv.Development;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(65535)
  PORT = 4200;

  /** Explicit list of frontend origins. A wildcard is never accepted. */
  @Transform(toList)
  @ArrayNotEmpty()
  @IsUrl(
    {
      require_tld: false,
      require_protocol: true,
      protocols: ['http', 'https'],
    },
    { each: true },
  )
  CORS_ORIGINS: string[];

  /**
   * How many reverse proxies (e.g. Dokploy's Traefik) sit in front of the app.
   * 0 = trust none: X-Forwarded-For is ignored, so clients cannot spoof their IP to dodge rate limits.
   */
  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(5)
  TRUST_PROXY = 0;

  @IsIn(LOG_LEVELS)
  LOG_LEVEL: LogLevel = 'info';

  @IsString()
  @Matches(/^\d+(b|kb|mb)$/i, {
    message: 'BODY_LIMIT must look like 100kb or 1mb',
  })
  BODY_LIMIT = '100kb';

  @Transform(toInt)
  @IsInt()
  @Min(1000)
  THROTTLE_TTL_MS = 60_000;

  @Transform(toInt)
  @IsInt()
  @Min(1)
  THROTTLE_LIMIT = 100;

  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['postgres', 'postgresql'],
  })
  DATABASE_URL: string;

  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['redis', 'rediss'],
  })
  REDIS_URL: string;

  // --- Auth ---

  /** A login session ends this many days after sign-in, however active it is. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(90)
  SESSION_ABSOLUTE_TTL_DAYS = 30;

  /** ...and earlier, after this many days without any request. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(90)
  SESSION_IDLE_TTL_DAYS = 7;

  /** Requests per window to login/register from one IP. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  AUTH_THROTTLE_LIMIT = 10;

  @Transform(toInt)
  @IsInt()
  @Min(1000)
  AUTH_THROTTLE_TTL_MS = 60_000;

  /** Failed logins for one account before it is locked for LOGIN_LOCK_SEC. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  LOGIN_MAX_FAILURES = 5;

  @Transform(toInt)
  @IsInt()
  @Min(10)
  LOGIN_LOCK_SEC = 900;

  // --- File storage (S3-compatible: RustFS locally, Selectel in production) ---

  @IsUrl({
    require_tld: false,
    require_protocol: true,
    protocols: ['http', 'https'],
  })
  S3_ENDPOINT: string;

  @IsString()
  S3_REGION = 'us-east-1';

  /** Bucket names: 3-63 lowercase letters, digits, dots and hyphens. */
  @Matches(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/, {
    message: 'S3_BUCKET must be a valid bucket name',
  })
  S3_BUCKET: string;

  @IsString()
  @Matches(/^\S{3,}$/, { message: 'S3_ACCESS_KEY must be set' })
  S3_ACCESS_KEY: string;

  @IsString()
  @Matches(/^\S{8,}$/, {
    message: 'S3_SECRET_KEY must be at least 8 characters',
  })
  S3_SECRET_KEY: string;

  /** Largest avatar upload accepted, in bytes. It is re-encoded to a small WebP anyway. */
  @Transform(toInt)
  @IsInt()
  @Min(10_000)
  @Max(20_000_000)
  AVATAR_MAX_BYTES = 5_000_000;

  /** File uploads allowed per IP per window (image decoding is CPU-heavy). */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  UPLOAD_THROTTLE_LIMIT = 10;

  @Transform(toInt)
  @IsInt()
  @Min(1000)
  UPLOAD_THROTTLE_TTL_MS = 60_000;

  // --- Live typing ---

  /** A line is committed once its author has not typed for this long. */
  @Transform(toInt)
  @IsInt()
  @Min(100)
  @Max(600_000)
  LIVE_COMMIT_IDLE_MS = 10_000;

  /** A committed phrase stays visible (and is kept in Redis for reconnecting clients) this long, then is gone. */
  @Transform(toInt)
  @IsInt()
  @Min(100)
  @Max(600_000)
  LIVE_PHRASE_TTL_MS = 30_000;

  /** How often idle lines are looked for: a line is committed up to this much after its idle time. */
  @Transform(toInt)
  @IsInt()
  @Min(20)
  @Max(10_000)
  LIVE_SWEEP_MS = 500;

  /** A socket's session is checked again this often: a revoked session is cut off within it. */
  @Transform(toInt)
  @IsInt()
  @Min(100)
  @Max(300_000)
  LIVE_AUTH_RECHECK_MS = 5_000;

  /** Live connections one user may hold at once (tabs, devices). */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(100)
  LIVE_MAX_SOCKETS_PER_USER = 10;

  /**
   * After a connection drops, others are told the person left only if they are not back
   * within this time: a flaky mobile network does not make them blink in and out.
   */
  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(120_000)
  LIVE_PRESENCE_GRACE_MS = 5_000;

  /**
   * Bytes waiting to be sent to one socket before it is disconnected: a client on a network
   * too slow to keep up would otherwise make the server buffer without end. It reconnects
   * and catches up from a fresh snapshot.
   */
  @Transform(toInt)
  @IsInt()
  @Min(16_384)
  @Max(64 * 1024 * 1024)
  LIVE_MAX_BUFFERED_BYTES = 1_048_576;

  // --- Materials ---

  /** Storage per user on Free, in MB: every file they uploaded counts. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  STORAGE_QUOTA_FREE_MB = 500;

  /** Storage per user on Pro, in MB. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(10_000_000)
  STORAGE_QUOTA_PRO_MB = 20_480;

  /** An upload not finished within this many hours is dropped and its space given back. */
  @Transform(toInt)
  @IsInt()
  @Min(1)
  @Max(720)
  UPLOAD_EXPIRE_HOURS = 24;

  /**
   * Tests only: lets link previews be fetched from 127.0.0.1 / ::1 (a local test server).
   * Every other private address stays refused. Refused in production.
   */
  @Transform(
    ({ value }: { value: unknown }) => value === true || value === 'true',
  )
  @IsBoolean()
  LINK_PREVIEW_ALLOW_LOOPBACK = false;

  // --- Rooms ---

  /** Monthly price of a separately paid extra room, in roubles (docs/rooms-spec.md §4 B). */
  @Transform(toInt)
  @IsInt()
  @Min(0)
  @Max(1_000_000)
  ROOM_EXTRA_PRICE_RUB = 199;
}

export function validateEnv(
  config: Record<string, unknown>,
): EnvironmentVariables {
  const env = plainToInstance(EnvironmentVariables, config, {
    excludeExtraneousValues: false,
  });
  const errors = validateSync(env, { skipMissingProperties: false });

  for (const origin of Array.isArray(env.CORS_ORIGINS)
    ? env.CORS_ORIGINS
    : []) {
    // Browsers send the bare origin (scheme://host:port), so anything else would never match.
    if (URL.canParse(origin) && new URL(origin).origin !== origin) {
      errors.push({
        property: 'CORS_ORIGINS',
        constraints: {
          origin: `must be a bare origin without path or trailing slash: ${origin}`,
        },
        children: [],
      });
    }
    if (env.NODE_ENV === NodeEnv.Production && !origin.startsWith('https://')) {
      errors.push({
        property: 'CORS_ORIGINS',
        constraints: { https: `production origins must use https: ${origin}` },
        children: [],
      });
    }
  }

  if (
    env.NODE_ENV === NodeEnv.Production &&
    typeof env.S3_ENDPOINT === 'string' &&
    !env.S3_ENDPOINT.startsWith('https://')
  ) {
    errors.push({
      property: 'S3_ENDPOINT',
      constraints: { https: 'production storage must use https' },
      children: [],
    });
  }

  if (env.NODE_ENV === NodeEnv.Production && env.LINK_PREVIEW_ALLOW_LOOPBACK) {
    errors.push({
      property: 'LINK_PREVIEW_ALLOW_LOOPBACK',
      constraints: { production: 'must be false in production' },
      children: [],
    });
  }

  if (env.SESSION_IDLE_TTL_DAYS > env.SESSION_ABSOLUTE_TTL_DAYS) {
    errors.push({
      property: 'SESSION_IDLE_TTL_DAYS',
      constraints: { order: 'must not exceed SESSION_ABSOLUTE_TTL_DAYS' },
      children: [],
    });
  }

  if (errors.length > 0) {
    // Only property names and rules are reported, never the values: they may hold secrets.
    const details = errors
      .map(
        (e) =>
          `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`,
      )
      .join('\n  ');
    throw new Error(`Invalid environment configuration:\n  ${details}`);
  }
  return env;
}
