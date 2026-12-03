import { plainToInstance, Transform } from 'class-transformer';
import {
  ArrayNotEmpty,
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
