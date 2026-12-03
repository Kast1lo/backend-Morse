import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { createTestApp } from './utils/create-app';
import { ProbeController } from './utils/probe.controller';

const LIMIT = 5;

describe('Rate limiting (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({
      controllers: [ProbeController],
      throttle: { ttl: 60_000, limit: LIMIT },
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it(`answers 429 after ${LIMIT} requests and says when to retry`, async () => {
    const http = request(app.getHttpServer());
    for (let i = 0; i < LIMIT; i++) {
      await http.get('/api/probe/query').expect(200);
    }
    const res = await http.get('/api/probe/query').expect(429);
    expect(res.headers['retry-after']).toBeDefined();
  });

  it('cannot be bypassed by spoofing X-Forwarded-For (TRUST_PROXY=0)', async () => {
    const http = request(app.getHttpServer());
    // The limit is already used up by the previous test; fake client IPs must not reset it.
    for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
      await http.get('/api/probe/query').set('X-Forwarded-For', ip).expect(429);
    }
  });

  it('does not throttle health checks (Dokploy polls them)', async () => {
    const http = request(app.getHttpServer());
    for (let i = 0; i < LIMIT * 2; i++) {
      await http.get('/api/health/live').expect(200);
    }
  });
});
