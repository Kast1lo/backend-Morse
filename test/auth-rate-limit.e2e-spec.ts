import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { newCredentials, PASSWORD } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { resetRedis } from './utils/database';

describe('Auth rate limiting per IP (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    await resetRedis();
    app = await createTestApp({ env: { AUTH_THROTTLE_LIMIT: '3' } });
  });

  afterAll(async () => {
    await app.close();
  });

  it('login and register share a strict per-IP limit', async () => {
    const http = request(app.getHttpServer());
    for (let i = 0; i < 3; i++) {
      await http
        .post('/api/auth/login')
        .send({ email: newCredentials().email, password: PASSWORD })
        .expect(401);
    }
    await http
      .post('/api/auth/login')
      .send({ email: newCredentials().email, password: PASSWORD })
      .expect(429);
    await http.post('/api/auth/register').send(newCredentials()).expect(429);
  });

  it('other routes are not affected by the auth limit', async () => {
    await request(app.getHttpServer()).get('/api/auth/me').expect(401);
  });
});
