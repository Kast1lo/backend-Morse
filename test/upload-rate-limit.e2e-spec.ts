import type { NestExpressApplication } from '@nestjs/platform-express';
import sharp from 'sharp';
import request from 'supertest';
import { registerUser } from './utils/auth';
import { createTestApp } from './utils/create-app';
import { createTestPrisma, resetDatabase, resetRedis } from './utils/database';

describe('Upload rate limiting per IP (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    const prisma = createTestPrisma();
    await resetDatabase(prisma);
    await prisma.$disconnect();
    await resetRedis();
    app = await createTestApp({ env: { UPLOAD_THROTTLE_LIMIT: '2' } });
  });

  afterAll(async () => {
    await app.close();
  });

  it('image uploads have their own strict limit (decoding costs CPU)', async () => {
    const { cookie } = await registerUser(app);
    const png = await sharp({
      create: { width: 32, height: 32, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    const upload = () =>
      request(app.getHttpServer())
        .put('/api/users/me/avatar')
        .set('Cookie', cookie)
        .attach('avatar', png, 'a.png');

    await upload().expect(200);
    await upload().expect(200);
    await upload().expect(429);

    // Other routes are not affected.
    await request(app.getHttpServer())
      .get('/api/users/me')
      .set('Cookie', cookie)
      .expect(200);
  });
});
