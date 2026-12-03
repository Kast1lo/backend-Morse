import type { IncomingMessage } from 'node:http';
import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import type { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

/** Largest frame a client may send. A full line of typing fits several times over. */
export const MAX_FRAME_BYTES = 16 * 1024;

/**
 * Heartbeat: the server pings every PING_INTERVAL_MS and drops a client that has not
 * answered within PING_TIMEOUT_MS more. A dead connection is noticed within ~25 s; the
 * presence grace (LIVE_PRESENCE_GRACE_MS) hides short drops from the others.
 */
export const PING_INTERVAL_MS = 15_000;
export const PING_TIMEOUT_MS = 10_000;

/** True only for an Origin header that is exactly one of the trusted frontend origins. */
export function isTrustedOrigin(
  origin: string | string[] | undefined,
  trusted: readonly string[],
): boolean {
  return typeof origin === 'string' && trusted.includes(origin);
}

/**
 * Pub/sub channel prefix shared by all servers of one deployment. Redis channels ignore the
 * logical database, so it is part of the key: tests (db 1) never hear development (db 0).
 */
export function liveChannelKey(db: number | undefined): string {
  return `morse:live:${db ?? 0}`;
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
 * - With Redis, every server of the deployment shares rooms through pub/sub: people connected
 *   to different servers see each other type.
 */
export class LiveIoAdapter extends IoAdapter {
  private readonly pubsub: Redis[] = [];

  constructor(
    app: INestApplicationContext,
    private readonly trustedOrigins: readonly string[],
    private readonly redis?: Redis,
  ) {
    super(app, { maxConcurrentMessages: 1, maxWaitingMessages: 200 });
  }

  createIOServer(port: number | undefined, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...options,
      transports: ['websocket'],
      allowUpgrades: false,
      serveClient: false,
      maxHttpBufferSize: MAX_FRAME_BYTES,
      connectTimeout: 10_000,
      pingInterval: PING_INTERVAL_MS,
      pingTimeout: PING_TIMEOUT_MS,
      allowRequest: (
        request: IncomingMessage,
        callback: (err: string | null | undefined, success: boolean) => void,
      ) => {
        const ok = isTrustedOrigin(request.headers.origin, this.trustedOrigins);
        callback(ok ? null : 'Origin not allowed', ok);
      },
    } as ServerOptions) as Server;

    if (this.redis) {
      // Pub/sub needs connections of its own. Unlike the main client they wait for Redis
      // and retry forever: losing them would silently split the servers apart.
      const options = {
        lazyConnect: false,
        enableOfflineQueue: true,
        maxRetriesPerRequest: null,
      };
      const pub = this.redis.duplicate(options);
      const sub = this.redis.duplicate(options);
      this.pubsub.push(pub, sub);
      server.adapter(
        createAdapter(pub, sub, { key: liveChannelKey(this.redis.options.db) }),
      );
    }
    return server;
  }

  async close(server: Server): Promise<void> {
    await super.close(server);
    await this.closePubsub();
  }

  async dispose(): Promise<void> {
    await super.dispose();
    await this.closePubsub();
  }

  private async closePubsub() {
    const clients = this.pubsub.splice(0);
    await Promise.all(clients.map((c) => c.quit().catch(() => c.disconnect())));
  }
}
