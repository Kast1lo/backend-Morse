import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-app';
import { ProbeController } from './utils/probe.controller';

const FRONTEND = 'http://localhost:4400';

describe('HTTP security (e2e)', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;

  beforeAll(async () => {
    app = await createTestApp({ controllers: [ProbeController] });
    http = request(app.getHttpServer());
  });

  afterAll(async () => {
    await app.close();
  });

  describe('security headers', () => {
    it('sets helmet headers and hides the framework', async () => {
      const res = await http.get('/api/health/live').expect(200);
      expect(res.headers['x-powered-by']).toBeUndefined();
      expect(res.headers['x-content-type-options']).toBe('nosniff');
      expect(res.headers['x-frame-options']).toBe('SAMEORIGIN');
      expect(res.headers['strict-transport-security']).toContain('max-age=');
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'self'",
      );
      expect(res.headers['content-security-policy']).toContain(
        "object-src 'none'",
      );
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      expect(res.headers['cross-origin-opener-policy']).toBe('same-origin');
    });
  });

  describe('CORS', () => {
    it('allows the Morse frontend', async () => {
      const res = await http
        .get('/api/health/live')
        .set('Origin', FRONTEND)
        .expect(200);
      expect(res.headers['access-control-allow-origin']).toBe(FRONTEND);
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('does not allow other origins', async () => {
      const res = await http
        .get('/api/health/live')
        .set('Origin', 'https://evil.example');
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('does not allow look-alike origins', async () => {
      for (const origin of [
        'http://localhost:4400.evil.example',
        'http://evil-localhost:4400',
        'https://localhost:4400',
        'http://localhost:4401',
        'null',
      ]) {
        const res = await http.get('/api/health/live').set('Origin', origin);
        expect(res.headers['access-control-allow-origin']).toBeUndefined();
      }
    });

    it('answers preflight only for the frontend and never with a wildcard', async () => {
      const ok = await http
        .options('/api/probe/echo')
        .set('Origin', FRONTEND)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type');
      expect(ok.status).toBe(204);
      expect(ok.headers['access-control-allow-origin']).toBe(FRONTEND);

      const evil = await http
        .options('/api/probe/echo')
        .set('Origin', 'https://evil.example')
        .set('Access-Control-Request-Method', 'POST');
      expect(evil.headers['access-control-allow-origin']).toBeUndefined();
      expect(JSON.stringify(evil.headers)).not.toContain('"*"');
    });
  });

  describe('input validation', () => {
    it('accepts a valid body and turns it into the DTO class', async () => {
      const res = await http
        .post('/api/probe/echo')
        .send({ name: 'Morse', age: 3 })
        .expect(201);
      expect(res.body).toEqual({
        dto: { name: 'Morse', age: 3 },
        isProbeDto: true,
        keys: ['name', 'age'],
      });
    });

    it('rejects unknown fields (mass assignment)', async () => {
      const res = await http
        .post('/api/probe/echo')
        .send({ name: 'Morse', age: 3, role: 'admin' })
        .expect(400);
      expect(JSON.stringify(res.body)).toContain('role');
    });

    it('rejects wrong types and out-of-range values', async () => {
      await http
        .post('/api/probe/echo')
        .send({ name: 'Morse', age: '3' })
        .expect(400);
      await http
        .post('/api/probe/echo')
        .send({ name: 'Morse', age: 101 })
        .expect(400);
      await http
        .post('/api/probe/echo')
        .send({ name: 'x'.repeat(33), age: 1 })
        .expect(400);
      await http
        .post('/api/probe/echo')
        .send({ name: { $ne: null }, age: 1 })
        .expect(400);
    });

    it('strips prototype pollution keys and leaves Object.prototype clean', async () => {
      // class-transformer drops __proto__ and constructor before validation,
      // so they never reach the handler (the server runs in this same process).
      for (const body of [
        '{"name":"a","age":1,"__proto__":{"polluted":true}}',
        '{"name":"a","age":1,"constructor":{"prototype":{"polluted":true}}}',
      ]) {
        const res = await http
          .post('/api/probe/echo')
          .set('Content-Type', 'application/json')
          .send(body)
          .expect(201);
        expect(res.body.keys).toEqual(['name', 'age']);
      }
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      expect(Object.prototype).not.toHaveProperty('polluted');
    });

    it('rejects malformed JSON with 400 and no parser internals', async () => {
      const res = await http
        .post('/api/probe/echo')
        .set('Content-Type', 'application/json')
        .send('{"name": "a", "age": ')
        .expect(400);
      expect(JSON.stringify(res.body)).not.toMatch(
        /at \w+ \(|node_modules|SyntaxError: /,
      );
    });

    it('does not parse nested query objects (no qs-style injection)', async () => {
      const res = await http
        .get('/api/probe/query?user[role]=admin&id[$ne]=1')
        .expect(200);
      for (const type of Object.values(
        res.body.types as Record<string, string>,
      )) {
        expect(type).toBe('string');
      }
    });
  });

  describe('request size', () => {
    it('rejects JSON bodies over the limit with 413', async () => {
      const big = { name: 'a', age: 1, pad: 'x'.repeat(150 * 1024) };
      await http.post('/api/probe/raw').send(big).expect(413);
    });

    it('rejects urlencoded bodies over the limit with 413', async () => {
      await http
        .post('/api/probe/raw')
        .set('Content-Type', 'application/x-www-form-urlencoded')
        .send(`pad=${'x'.repeat(150 * 1024)}`)
        .expect(413);
    });
  });

  describe('error handling', () => {
    it('hides internal error details', async () => {
      const res = await http.get('/api/probe/crash').expect(500);
      expect(res.body).toEqual({
        statusCode: 500,
        message: 'Internal server error',
      });
      expect(JSON.stringify(res.body)).not.toMatch(
        /secret-password|\/srv\/morse|secret\.ts/,
      );
    });

    it('answers unknown routes with a plain 404', async () => {
      const res = await http.get('/api/does-not-exist').expect(404);
      expect(JSON.stringify(res.body)).not.toMatch(/at \w+ \(|node_modules/);
    });

    it('does not allow TRACE', async () => {
      const res = await http.trace('/api/health/live');
      expect(res.status).toBeGreaterThanOrEqual(400);
    });
  });

  describe('API docs', () => {
    it('are available outside production', async () => {
      await http.get('/api/docs-json').expect(200);
    });
  });
});
