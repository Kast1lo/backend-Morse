import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Params } from 'nestjs-pino';
import { NodeEnv, type EnvironmentVariables } from './env.validation';

/** Headers that carry credentials: always masked, wherever they appear in a log line. */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
];

type Env = Pick<EnvironmentVariables, 'LOG_LEVEL' | 'NODE_ENV'>;

export function buildLoggerParams(env: Env): Params {
  return {
    pinoHttp: {
      level: env.LOG_LEVEL,
      redact: { paths: REDACTED_PATHS, censor: '[redacted]' },
      serializers: {
        // Log the path only: query strings may carry tokens (e.g. invite links).
        req: (
          req: IncomingMessage & {
            id?: unknown;
            headers: Record<string, unknown>;
          },
        ) => ({
          id: req.id,
          method: req.method,
          url: req.url?.split('?')[0],
          headers: {
            'user-agent': req.headers['user-agent'],
            authorization: req.headers.authorization,
            cookie: req.headers.cookie,
          },
        }),
        res: (res: ServerResponse) => ({ statusCode: res.statusCode }),
      },
      transport:
        env.NODE_ENV === NodeEnv.Development
          ? { target: 'pino-pretty', options: { singleLine: true } }
          : undefined,
    },
  };
}
