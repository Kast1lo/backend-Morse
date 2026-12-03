import type { IncomingMessage } from 'node:http';
import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import type { Server, ServerOptions } from 'socket.io';

/** Largest frame a client may send. A full line of typing fits several times over. */
export const MAX_FRAME_BYTES = 16 * 1024;

/** True only for an Origin header that is exactly one of the trusted frontend origins. */
export function isTrustedOrigin(
  origin: string | string[] | undefined,
  trusted: readonly string[],
): boolean {
  return typeof origin === 'string' && trusted.includes(origin);
}

/**
 * Socket.IO server settings for the whole app.
 *
 * - WebSocket only: no HTTP long-polling, whose POST requests would carry cookies outside
 *   the CSRF protection of the HTTP API.
 * - Origin checked on the handshake. WebSockets are not covered by CORS: without this, any
 *   site the user visits could open a socket with their cookie (cross-site WebSocket hijacking).
 * - Small frames, so one client cannot make the server buffer megabytes.
 * - One message per event per client at a time: a client's typing batches are applied in the
 *   order they were sent. One with too many waiting is disconnected.
 */
export class LiveIoAdapter extends IoAdapter {
  constructor(
    app: INestApplicationContext,
    private readonly trustedOrigins: readonly string[],
  ) {
    super(app, { maxConcurrentMessages: 1, maxWaitingMessages: 200 });
  }

  createIOServer(port: number | undefined, options?: ServerOptions): Server {
    return super.createIOServer(port, {
      ...options,
      transports: ['websocket'],
      allowUpgrades: false,
      serveClient: false,
      maxHttpBufferSize: MAX_FRAME_BYTES,
      connectTimeout: 10_000,
      allowRequest: (
        request: IncomingMessage,
        callback: (err: string | null | undefined, success: boolean) => void,
      ) => {
        const ok = isTrustedOrigin(request.headers.origin, this.trustedOrigins);
        callback(ok ? null : 'Origin not allowed', ok);
      },
    } as ServerOptions);
  }
}
