import { Writable } from 'node:stream';
import pino from 'pino';
import { buildLoggerParams } from './logger.config';
import { NodeEnv } from './env.validation';

/** Runs a fake request/response through the app's pino settings and returns the JSON line. */
function logRequest(
  req: Record<string, unknown>,
  res: Record<string, unknown>,
) {
  const params = buildLoggerParams({
    LOG_LEVEL: 'info',
    NODE_ENV: NodeEnv.Test,
  });
  const opts = params.pinoHttp as pino.LoggerOptions;
  let line = '';
  const sink = new Writable({
    write(chunk: Buffer, _enc, cb) {
      line += chunk.toString();
      cb();
    },
  });
  const logger = pino(
    { level: opts.level, redact: opts.redact, serializers: opts.serializers },
    sink,
  );
  logger.info({ req, res }, 'request completed');
  return { raw: line, json: JSON.parse(line) as Record<string, any> };
}

describe('logger config', () => {
  it('uses JSON output outside development', () => {
    const params = buildLoggerParams({
      LOG_LEVEL: 'info',
      NODE_ENV: NodeEnv.Production,
    });
    expect((params.pinoHttp as pino.LoggerOptions).transport).toBeUndefined();
  });

  describe('security', () => {
    const req = {
      id: 1,
      method: 'GET',
      url: '/api/rooms/join?token=invite-secret-token',
      headers: {
        authorization: 'Bearer secret-jwt',
        cookie: 'refresh=secret-cookie',
        'user-agent': 'jest',
        'x-api-key': 'secret-api-key',
      },
    };
    const res = {
      statusCode: 200,
      getHeaders: () => ({ 'set-cookie': 'refresh=secret-cookie' }),
    };

    it('masks authorization and cookie headers', () => {
      const { raw, json } = logRequest(req, res);
      expect(json.req.headers.authorization).toBe('[redacted]');
      expect(json.req.headers.cookie).toBe('[redacted]');
      expect(raw).not.toContain('secret-jwt');
      expect(raw).not.toContain('secret-cookie');
    });

    it('drops the query string, which may carry tokens', () => {
      const { raw, json } = logRequest(req, res);
      expect(json.req.url).toBe('/api/rooms/join');
      expect(raw).not.toContain('invite-secret-token');
    });

    it('does not log headers outside the allow-list', () => {
      const { raw } = logRequest(req, res);
      expect(raw).not.toContain('secret-api-key');
    });

    it('logs only the status code of the response', () => {
      const { json } = logRequest(req, res);
      expect(json.res).toEqual({ statusCode: 200 });
    });
  });
});
