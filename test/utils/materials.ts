import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { FRONTEND, sleep } from './live';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');

/** tus POST: starts an upload. Returns the response (Location holds the upload URL). */
export function tusCreate(
  app: NestExpressApplication,
  cookie: string,
  meta: { conversationId?: string; filename?: string },
  size: number | null,
  extraHeaders: Record<string, string> = {},
) {
  const metadata = Object.entries(meta)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k} ${b64(v!)}`)
    .join(',');
  const req = request(app.getHttpServer())
    .post('/api/materials/uploads')
    .set('Cookie', cookie)
    .set('Origin', FRONTEND)
    .set('Tus-Resumable', '1.0.0')
    .set('Upload-Metadata', metadata);
  if (size !== null) req.set('Upload-Length', String(size));
  for (const [k, v] of Object.entries(extraHeaders)) req.set(k, v);
  return req;
}

/** The upload id from a tus Location header. */
export const uploadId = (location: string) => location.split('/').pop()!;

export function tusPatch(
  app: NestExpressApplication,
  cookie: string,
  id: string,
  offset: number,
  chunk: Buffer,
) {
  return request(app.getHttpServer())
    .patch(`/api/materials/uploads/${id}`)
    .set('Cookie', cookie)
    .set('Origin', FRONTEND)
    .set('Tus-Resumable', '1.0.0')
    .set('Upload-Offset', String(offset))
    .set('Content-Type', 'application/offset+octet-stream')
    .send(chunk);
}

export function tusHead(
  app: NestExpressApplication,
  cookie: string,
  id: string,
) {
  return request(app.getHttpServer())
    .head(`/api/materials/uploads/${id}`)
    .set('Cookie', cookie)
    .set('Tus-Resumable', '1.0.0');
}

/** Uploads a whole file in one chunk and returns the material id. */
export async function upload(
  app: NestExpressApplication,
  cookie: string,
  conversationId: string,
  filename: string,
  body: Buffer,
): Promise<string> {
  const created = await tusCreate(
    app,
    cookie,
    { conversationId, filename },
    body.length,
  );
  if (created.status !== 201) {
    throw new Error(`tus create: ${created.status} ${created.text}`);
  }
  const id = uploadId(created.headers.location);
  const sent = await tusPatch(app, cookie, id, 0, body);
  if (sent.status !== 204)
    throw new Error(`tus patch: ${sent.status} ${sent.text}`);
  return id;
}

/** Polls a material until the background job has finished with it. */
export async function waitReady(
  app: NestExpressApplication,
  cookie: string,
  id: string,
  ms = 10_000,
) {
  const until = Date.now() + ms;
  for (;;) {
    const res = await request(app.getHttpServer())
      .get(`/api/materials/${id}`)
      .set('Cookie', cookie);
    if (res.status === 200 && res.body.material.status === 'READY') {
      return res.body.material;
    }
    if (Date.now() > until) {
      throw new Error(
        `material ${id} not ready: ${res.status} ${JSON.stringify(res.body)}`,
      );
    }
    await sleep(100);
  }
}

/** Polls until `check` passes (background jobs). */
export async function eventually(check: () => Promise<boolean>, ms = 10_000) {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error('condition not met in time');
    await sleep(100);
  }
}

export async function storageOf(app: NestExpressApplication, cookie: string) {
  const res = await request(app.getHttpServer())
    .get('/api/materials/storage')
    .set('Cookie', cookie)
    .expect(200);
  return res.body.storage as { used: number; limit: number; plan: string };
}
