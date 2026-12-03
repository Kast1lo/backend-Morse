import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';

export const PASSWORD = 'correct horse battery staple';

/** Unique credentials per call: suites never collide, even across runs. */
export function newCredentials(
  overrides: Partial<{
    email: string;
    username: string;
    password: string;
  }> = {},
) {
  const tag = randomUUID().replaceAll('-', '').slice(0, 12);
  return {
    email: `u_${tag}@morse.test`,
    username: `u_${tag}`,
    password: PASSWORD,
    ...overrides,
  };
}

/** The `name=value` part of the session cookie a response set. */
export function sessionCookie(res: request.Response): string {
  const header = res.headers['set-cookie'] as unknown as string[] | undefined;
  const cookie = header?.find((c) => c.startsWith('__Host-sid='));
  if (!cookie) throw new Error('no session cookie in response');
  return cookie.split(';')[0];
}

export async function registerUser(
  app: NestExpressApplication,
  overrides: Partial<{
    email: string;
    username: string;
    password: string;
  }> = {},
) {
  const credentials = newCredentials(overrides);
  const res = await request(app.getHttpServer())
    .post('/api/auth/register')
    .send(credentials)
    .expect(201);
  return {
    credentials,
    user: res.body.user as { id: string; email: string; username: string },
    cookie: sessionCookie(res),
  };
}

/** Only what the login endpoint accepts. */
export const loginBody = (c: { email: string; password: string }) => ({
  email: c.email,
  password: c.password,
});
