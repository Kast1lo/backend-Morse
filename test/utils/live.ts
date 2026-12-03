import type { AddressInfo } from 'node:net';
import type { NestExpressApplication } from '@nestjs/platform-express';
import request from 'supertest';
import { io, type Socket } from 'socket.io-client';
import { LIVE_PATH } from '../../src/modules/live/live.gateway';

export const FRONTEND = 'http://localhost:4400';

/** Starts the app on a free local port (sockets need a real listener) and returns its URL. */
export async function listen(app: NestExpressApplication): Promise<string> {
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as AddressInfo;
  return `http://127.0.0.1:${port}`;
}

/** Opens a live socket like the browser would: session cookie, frontend Origin, WebSocket. */
export function connectLive(
  url: string,
  options: {
    cookie?: string;
    origin?: string | null;
    transports?: string[];
  } = {},
): Promise<Socket> {
  const headers: Record<string, string> = {};
  if (options.cookie) headers.cookie = options.cookie;
  if (options.origin !== null) headers.origin = options.origin ?? FRONTEND;
  const socket = io(url, {
    path: LIVE_PATH,
    transports: options.transports ?? ['websocket'],
    extraHeaders: headers,
    reconnection: false,
    forceNew: true,
    timeout: 3000,
  });
  return new Promise((resolve, reject) => {
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (error) => {
      socket.close();
      reject(error);
    });
  });
}

/** Emits with an acknowledgement and returns the server's answer. */
export function ask<T = any>(
  socket: Socket,
  event: string,
  payload: unknown,
): Promise<T> {
  return socket.timeout(3000).emitWithAck(event, payload) as Promise<T>;
}

/** The next `event` the socket receives (rejects after `ms`). */
export function next<T = any>(
  socket: Socket,
  event: string,
  ms = 3000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`no "${event}" within ${ms} ms`));
    }, ms);
    const handler = (data: T) => {
      clearTimeout(timer);
      resolve(data);
    };
    socket.once(event, handler);
  });
}

/** Resolves when the socket is disconnected by the server (rejects after `ms`). */
export function disconnected(socket: Socket, ms = 3000): Promise<string> {
  if (!socket.connected) return Promise.resolve('already');
  return next<string>(socket, 'disconnect', ms);
}

/** Collects every `event` the socket receives, to assert that nothing (or something) arrived. */
export function collect<T = any>(socket: Socket, event: string): T[] {
  const seen: T[] = [];
  socket.on(event, (data: T) => seen.push(data));
  return seen;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Opens (or finds) the direct conversation between the cookie's user and `username`. */
export async function openDirect(
  app: NestExpressApplication,
  cookie: string,
  username: string,
): Promise<string> {
  const res = await request(app.getHttpServer())
    .post('/api/conversations/direct')
    .set('Cookie', cookie)
    .send({ username });
  if (res.status !== 200 && res.status !== 201) {
    throw new Error(`openDirect: ${res.status} ${JSON.stringify(res.body)}`);
  }
  return res.body.conversation.id as string;
}
