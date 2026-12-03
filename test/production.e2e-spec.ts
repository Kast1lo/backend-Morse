import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { StorageService } from '../src/core/storage/storage.service';
import { createTestApp } from './utils/create-app';
import { ProbeController } from './utils/probe.controller';

const FRONTEND = 'https://morse.example';

describe('Production mode (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    app = await createTestApp({
      env: {
        NODE_ENV: 'production',
        CORS_ORIGINS: FRONTEND,
        S3_ENDPOINT: 'https://storage.invalid',
      },
      controllers: [ProbeController],
      // Production requires https storage; there is none locally, and these tests are about HTTP.
      overrides: [
        {
          provide: StorageService,
          useValue: {
            ping: () => Promise.resolve(),
            // Read by the upload service at startup; nothing is sent there.
            s3Config: {
              bucket: 'morse-prod-test',
              region: 'us-east-1',
              endpoint: 'https://s3.example',
              credentials: {
                accessKeyId: 'test',
                secretAccessKey: 'test-secret',
              },
              forcePathStyle: true,
            },
          },
        },
      ],
    });
  });

  afterAll(async () => {
    await app.close();
  });

  it('does not serve API docs', async () => {
    await request(app.getHttpServer()).get('/api/docs').expect(404);
    await request(app.getHttpServer()).get('/api/docs-json').expect(404);
  });

  it('does not echo validation details back', async () => {
    const res = await request(app.getHttpServer())
      .post('/api/probe/echo')
      .send({ name: 'a', age: 1, role: 'admin' })
      .expect(400);
    expect(JSON.stringify(res.body)).not.toContain('role');
  });

  it('allows only the https production frontend', async () => {
    const ok = await request(app.getHttpServer())
      .get('/api/health/live')
      .set('Origin', FRONTEND);
    expect(ok.headers['access-control-allow-origin']).toBe(FRONTEND);

    const dev = await request(app.getHttpServer())
      .get('/api/health/live')
      .set('Origin', 'http://localhost:4400');
    expect(dev.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('still hides internal errors', async () => {
    const res = await request(app.getHttpServer())
      .get('/api/probe/crash')
      .expect(500);
    expect(res.body).toEqual({
      statusCode: 500,
      message: 'Internal server error',
    });
  });
});
