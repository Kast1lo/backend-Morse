import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-app';

describe('Health (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp();
  });

  afterAll(async () => {
    await app.close();
  });

  it('GET /api/health/live → 200', async () => {
    await request(app.getHttpServer())
      .get('/api/health/live')
      .expect(200)
      .expect({ status: 'ok' });
  });

  it('GET /api/health/ready → 200 with real Postgres, Redis and storage', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/health/ready')
      .expect(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.info).toEqual({
      database: { status: 'up' },
      redis: { status: 'up' },
      storage: { status: 'up' },
    });
  });

  it('readiness responses are never cached', async () => {
    const res = await request(app.getHttpServer()).get('/api/health/ready');
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('routes live under the /api prefix only', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(404);
  });
});
