import {
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AuthenticationEvents,
  Public,
  WsAuthenticator,
} from '@nestjs/authentication';
import {
  ConnectedSocket,
  MessageBody,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
  type OnGatewayInit,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
} from '@nestjs/websockets';
import type { Subscription } from 'rxjs';
import type { Server } from 'socket.io';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ConversationEvents } from '../conversations/conversation-events';
import { ConversationsService } from '../conversations/conversations.service';
import type { PublicUser } from '../users/interfaces/user.interface';
import { applyOps, isBoundary } from './live-line';
import { LiveStateService } from './live-state.service';
import { LiveEvent, parseConv, parseType } from './live.protocol';
import { isBackedUp } from './backpressure';
import { TokenBucket } from './token-bucket';
import type {
  ErrorCode,
  JoinAck,
  TypeAck,
} from './interfaces/live-protocol.interface';
import type {
  LiveSocket,
  LiveSocketData,
  ServerSideEvents,
} from './interfaces/live-socket.interface';

export const LIVE_PATH = '/api/live';

/** Conversations one socket may have open at once. */
const MAX_JOINED = 50;
/** Invalid or refused messages before a socket is cut off. */
const MAX_STRIKES = 20;

/** Server-to-server message (through Redis): take these sockets out of a conversation. */
const EVICT = 'live:evict';

const roomOf = (conv: string) => `conv:${conv}`;
const userRoom = (user: string) => `user:${user}`;
const sessionRoom = (session: string) => `session:${session}`;

/**
 * Live typing. Every socket is signed in by its session cookie on the handshake (before
 * "connect" reaches the client), and stays bound to that user: the author of every edit
 * comes from the socket, never from the message.
 *
 * The global HTTP guard would read the session from the database on every typing batch,
 * so the gateway is @Public() and keeps sessions honest itself: sign-out events cut sockets
 * at once, and every socket's session is checked again every LIVE_AUTH_RECHECK_MS
 * (expired sessions, password changes, sessions revoked from another device).
 */
@Public()
@WebSocketGateway({ path: LIVE_PATH })
export class LiveGateway
  implements
    OnGatewayInit,
    OnGatewayConnection,
    OnGatewayDisconnect,
    OnApplicationBootstrap,
    OnModuleDestroy
{
  @WebSocketServer() private readonly server!: Server;

  private readonly logger = new Logger(LiveGateway.name);
  /** Per server: with several servers a user may hold this many on each. */
  private readonly socketsPerUser = new Map<string, number>();
  /** Dropped connections waiting out the presence grace: `${conv} ${user}` → timer. */
  private readonly departures = new Map<string, NodeJS.Timeout>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly subscriptions: Subscription[] = [];
  private sweeping = false;
  private rechecking = false;

  private readonly idleMs: number;
  private readonly phraseTtlMs: number;
  private readonly sweepMs: number;
  private readonly recheckMs: number;
  private readonly maxSocketsPerUser: number;
  private readonly presenceGraceMs: number;
  private readonly maxBufferedBytes: number;

  constructor(
    private readonly wsAuth: WsAuthenticator,
    private readonly authEvents: AuthenticationEvents,
    private readonly conversations: ConversationsService,
    private readonly conversationEvents: ConversationEvents,
    private readonly state: LiveStateService,
    private readonly prisma: PrismaService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.idleMs = config.get('LIVE_COMMIT_IDLE_MS', { infer: true });
    this.phraseTtlMs = config.get('LIVE_PHRASE_TTL_MS', { infer: true });
    this.sweepMs = config.get('LIVE_SWEEP_MS', { infer: true });
    this.recheckMs = config.get('LIVE_AUTH_RECHECK_MS', { infer: true });
    this.maxSocketsPerUser = config.get('LIVE_MAX_SOCKETS_PER_USER', {
      infer: true,
    });
    this.presenceGraceMs = config.get('LIVE_PRESENCE_GRACE_MS', {
      infer: true,
    });
    this.maxBufferedBytes = config.get('LIVE_MAX_BUFFERED_BYTES', {
      infer: true,
    });
  }

  // --- Connections ---

  /** Handshake: a socket that is not signed in never connects. */
  afterInit(server: Server) {
    server.use((socket: LiveSocket, next) => {
      this.authenticate(socket).then(
        (refusal) => next(refusal ? new Error(refusal) : undefined),
        (error: unknown) => {
          this.logger.error({ err: error }, 'Live handshake failed');
          next(new Error('unavailable'));
        },
      );
    });
  }

  private async authenticate(socket: LiveSocket): Promise<string | null> {
    const result = await this.wsAuth.authenticateConnection(socket, undefined, {
      required: false,
    });
    if (!result) return 'unauthorized';
    // The session provider signs users in as PublicUser (see SessionAuthProvider).
    const user = result.user as PublicUser;
    if ((this.socketsPerUser.get(user.id) ?? 0) >= this.maxSocketsPerUser) {
      return 'too_many_connections';
    }
    const settings = await this.prisma.user.findUnique({
      where: { id: user.id },
      select: { showOnlineStatus: true },
    });
    if (!settings) return 'unauthorized';

    this.socketsPerUser.set(
      user.id,
      (this.socketsPerUser.get(user.id) ?? 0) + 1,
    );
    const now = Date.now();
    Object.assign(socket.data, {
      user,
      sessionId: (result.session as { id?: string } | undefined)?.id,
      showOnline: settings.showOnlineStatus,
      checkedAt: now,
      convs: new Set<string>(),
      typing: new TokenBucket(60, 30, now),
      control: new TokenBucket(20, 5, now),
      strikes: 0,
    } satisfies LiveSocketData);
    return null;
  }

  async handleConnection(socket: LiveSocket) {
    const data = socket.data as LiveSocketData;
    await socket.join(userRoom(data.user.id));
    if (data.sessionId) await socket.join(sessionRoom(data.sessionId));
    // Still in its rooms here, unlike in handleDisconnect. Others are told only if the
    // person is not back (on any device, any server) within the presence grace.
    socket.on('disconnecting', () => {
      if (!data.showOnline) return;
      for (const conv of data.convs) this.scheduleDeparture(conv, data.user.id);
    });
  }

  handleDisconnect(socket: LiveSocket) {
    const id = socket.data.user?.id;
    if (!id) return;
    const left = (this.socketsPerUser.get(id) ?? 1) - 1;
    if (left > 0) this.socketsPerUser.set(id, left);
    else this.socketsPerUser.delete(id);
  }

  // --- Conversations ---

  @SubscribeMessage(LiveEvent.Join)
  async join(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: unknown,
  ): Promise<JoinAck> {
    const data = this.dataOf(socket);
    if (!data) return { error: 'rejected' };
    if (!data.control.take()) return this.refuse(socket, 'rate_limited');
    const payload = parseConv(body);
    if (!payload) return this.refuse(socket, 'invalid');
    const { conv } = payload;

    let members: string[];
    try {
      const conversation = await this.conversations.get(data.user.id, conv);
      members = conversation.members.map((m) => m.id);
    } catch (e) {
      if (e instanceof NotFoundException)
        return this.refuse(socket, 'not_found');
      throw e;
    }
    if (!data.convs.has(conv) && data.convs.size >= MAX_JOINED) {
      return { error: 'rejected' };
    }

    const room = roomOf(conv);
    // Back within the presence grace: for the others they never left.
    const returning = this.cancelDeparture(conv, data.user.id);
    const alreadyHere =
      returning || (await this.userIsHere(room, data.user.id));
    await socket.join(room);
    data.convs.add(conv);
    if (!alreadyHere && data.showOnline) {
      socket
        .to(room)
        .emit(LiveEvent.Presence, { conv, user: data.user.id, here: true });
    }

    const { lines, phrases } = await this.state.snapshot(
      conv,
      members,
      Date.now(),
      this.phraseTtlMs,
    );
    return {
      ok: true,
      conv,
      lines,
      phrases,
      here: await this.visibleUsers(room),
      phraseTtlMs: this.phraseTtlMs,
    };
  }

  @SubscribeMessage(LiveEvent.Leave)
  async leave(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: unknown,
  ): Promise<{ ok: true } | { error: ErrorCode }> {
    const data = this.dataOf(socket);
    if (!data) return { error: 'rejected' };
    if (!data.control.take()) return this.refuse(socket, 'rate_limited');
    const payload = parseConv(body);
    if (!payload) return this.refuse(socket, 'invalid');
    if (data.convs.delete(payload.conv)) {
      await this.announceLeft(socket, payload.conv);
      await socket.leave(roomOf(payload.conv));
    }
    return { ok: true };
  }

  // --- Typing ---

  @SubscribeMessage(LiveEvent.Type)
  async type(
    @ConnectedSocket() socket: LiveSocket,
    @MessageBody() body: unknown,
  ): Promise<TypeAck> {
    const data = this.dataOf(socket);
    if (!data) return { error: 'rejected' };
    if (!data.typing.take()) return this.refuse(socket, 'rate_limited');
    const batch = parseType(body);
    if (!batch) return this.refuse(socket, 'invalid');
    if (!data.convs.has(batch.conv)) return { error: 'not_joined' };

    const author = data.user.id;
    const line = await this.state.getLine(batch.conv, author);
    if (batch.seq !== line.seq + 1) return { error: 'out_of_sync', line };

    const applied = applyOps(line.text, batch.ops);
    if (
      !applied.ok ||
      batch.cursor > applied.text.length ||
      !isBoundary(applied.text, batch.cursor)
    ) {
      return this.refuse(socket, 'rejected');
    }

    const written = await this.state.write(
      batch.conv,
      author,
      {
        expectedSeq: line.seq,
        seq: batch.seq,
        text: applied.text,
        cursor: batch.cursor,
      },
      applied.text !== line.text,
      Date.now(),
    );
    // Another tab of the same user, or the commit timer, changed the line meanwhile.
    if (!written.ok) return { error: 'out_of_sync', line: written.current };

    socket.to(roomOf(batch.conv)).emit(LiveEvent.Typed, {
      conv: batch.conv,
      author,
      seq: batch.seq,
      ops: batch.ops,
      cursor: batch.cursor,
    });
    return { ok: true, seq: batch.seq };
  }

  // --- Timers: commits and session checks ---

  onApplicationBootstrap() {
    this.timers.push(
      setInterval(() => void this.sweep(), this.sweepMs),
      setInterval(() => void this.recheckSessions(), this.recheckMs),
    );
    for (const timer of this.timers) timer.unref();

    // Signed out on this or another device: those sockets go at once.
    this.subscriptions.push(
      this.authEvents.events$.subscribe((event) => {
        if (event.type !== 'sign-out') return;
        const room = event.everywhere
          ? userRoom(event.userId)
          : event.sessionId && sessionRoom(event.sessionId);
        if (room) this.server.in(room).disconnectSockets(true);
      }),
      // Left or removed from a room: their sockets stop receiving it at once.
      this.conversationEvents.memberRemoved$.subscribe(({ conv, userId }) => {
        this.evictEverywhere(conv, userRoom(userId));
      }),
      // Room deleted: everyone is out.
      this.conversationEvents.closed$.subscribe(({ conv }) => {
        this.evictEverywhere(conv, roomOf(conv));
      }),
      // Library changes: open libraries refresh (through Redis, on every server).
      this.conversationEvents.material$.subscribe(({ conv, id, change }) => {
        this.server
          .to(roomOf(conv))
          .emit(LiveEvent.Material, { conv, id, change });
      }),
    );
    // The same, asked by another server (the change happened there).
    (this.server as unknown as ServerSideEvents).on(
      EVICT,
      (conv: unknown, selector: unknown) => {
        if (typeof conv === 'string' && typeof selector === 'string')
          void this.evict(conv, selector);
      },
    );
  }

  onModuleDestroy() {
    for (const timer of this.timers) clearInterval(timer);
    for (const timer of this.departures.values()) clearTimeout(timer);
    this.departures.clear();
    for (const subscription of this.subscriptions) subscription.unsubscribe();
  }

  /** Commits lines idle for LIVE_COMMIT_IDLE_MS and tells everyone in the conversation. */
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const committed = await this.state.commitIdle(
        Date.now(),
        this.idleMs,
        this.phraseTtlMs,
      );
      for (const { conv, phrase, seq } of committed) {
        this.server
          .to(roomOf(conv))
          .emit(LiveEvent.Committed, { conv, ...phrase, seq });
      }
      this.dropSlowSockets();
    } catch (error) {
      // Never log what was typed: the error is about Redis, not the text.
      this.logger.warn({ err: error }, 'Committing idle lines failed');
    } finally {
      this.sweeping = false;
    }
  }

  /** Cuts sockets whose session ended (expired, revoked, rotated away, user deleted). */
  async recheckSessions(): Promise<void> {
    if (this.rechecking) return;
    this.rechecking = true;
    try {
      const stale = Date.now() - this.recheckMs;
      for (const socket of this.server.sockets.sockets.values()) {
        const data = (socket as LiveSocket).data;
        if (!data.user || (data.checkedAt ?? 0) > stale) continue;
        const result = await this.wsAuth.authenticateConnection(
          socket,
          undefined,
          { required: false },
        );
        if ((result?.user as PublicUser | undefined)?.id === data.user.id)
          data.checkedAt = Date.now();
        else socket.disconnect(true);
      }
    } catch (error) {
      this.logger.warn({ err: error }, 'Re-checking live sessions failed');
    } finally {
      this.rechecking = false;
    }
  }

  /**
   * A client that cannot take what is sent to it fast enough is disconnected before the server
   * buffers megabytes for it. Nothing is lost: it reconnects and joins again for a snapshot.
   */
  private dropSlowSockets() {
    for (const socket of this.server.sockets.sockets.values()) {
      if (isBackedUp(socket.conn, this.maxBufferedBytes)) {
        this.logger.warn(
          { user: (socket as LiveSocket).data.user?.id },
          'Disconnected a live socket that could not keep up',
        );
        socket.disconnect(true);
      }
    }
  }

  /** Evicts on this server now, and on every other server through Redis. */
  private evictEverywhere(conv: string, selector: string) {
    void this.evict(conv, selector);
    try {
      this.server.serverSideEmit(EVICT, conv, selector);
    } catch (error) {
      this.logger.warn({ err: error }, 'Telling other servers to evict failed');
    }
  }

  /** Takes this server's sockets in `selector` out of the conversation and tells them so. */
  private async evict(conv: string, selector: string): Promise<void> {
    const room = roomOf(conv);
    try {
      const sockets = await this.server.local.in(selector).fetchSockets();
      for (const remote of sockets) {
        const socket = this.server.sockets.sockets.get(remote.id) as
          LiveSocket | undefined;
        if (!socket?.rooms.has(room)) continue;
        socket.data.convs?.delete(conv);
        await this.announceLeft(socket, conv);
        await socket.leave(room);
        socket.emit(LiveEvent.Removed, { conv });
      }
    } catch (error) {
      this.logger.warn(
        { err: error },
        'Removing sockets from a conversation failed',
      );
    }
  }

  // --- Helpers ---

  private dataOf(socket: LiveSocket): LiveSocketData | null {
    return socket.data.user ? (socket.data as LiveSocketData) : null;
  }

  /** Answers with an error; a socket that keeps sending bad or too many messages is cut off. */
  private refuse<E extends ErrorCode>(
    socket: LiveSocket,
    error: E,
  ): { error: E } {
    const data = socket.data as LiveSocketData;
    data.strikes += 1;
    if (data.strikes >= MAX_STRIKES) socket.disconnect(true);
    return { error };
  }

  private async socketsOf(room: string, user: string, except?: string) {
    const sockets = await this.server.in(room).fetchSockets();
    return sockets.filter(
      (s) => (s.data as LiveSocketData).user?.id === user && s.id !== except,
    );
  }

  private async userIsHere(room: string, user: string): Promise<boolean> {
    return (await this.socketsOf(room, user)).length > 0;
  }

  /** Who has the conversation open, among those who let others see that. */
  private async visibleUsers(room: string): Promise<string[]> {
    const sockets = await this.server.in(room).fetchSockets();
    const users = sockets
      .map((s) => s.data as LiveSocketData)
      .filter((d) => d.showOnline)
      .map((d) => d.user.id);
    return [...new Set(users)];
  }

  private departureKey = (conv: string, user: string) => `${conv} ${user}`;

  /** Says "left" after the presence grace, unless the person has the conversation open again. */
  private scheduleDeparture(conv: string, user: string) {
    const key = this.departureKey(conv, user);
    clearTimeout(this.departures.get(key));
    const timer = setTimeout(() => {
      this.departures.delete(key);
      void this.announceIfGone(conv, user);
    }, this.presenceGraceMs);
    timer.unref();
    this.departures.set(key, timer);
  }

  private cancelDeparture(conv: string, user: string): boolean {
    const key = this.departureKey(conv, user);
    const timer = this.departures.get(key);
    if (!timer) return false;
    clearTimeout(timer);
    this.departures.delete(key);
    return true;
  }

  private async announceIfGone(conv: string, user: string) {
    const room = roomOf(conv);
    try {
      if (await this.userIsHere(room, user)) return;
      this.server
        .to(room)
        .emit(LiveEvent.Presence, { conv, user, here: false });
    } catch (error) {
      this.logger.warn({ err: error }, 'Announcing a departure failed');
    }
  }

  private async announceLeft(socket: LiveSocket, conv: string) {
    const data = socket.data as LiveSocketData;
    if (!data.showOnline) return;
    const room = roomOf(conv);
    const others = await this.socketsOf(room, data.user.id, socket.id);
    if (others.length === 0) {
      socket
        .to(room)
        .emit(LiveEvent.Presence, { conv, user: data.user.id, here: false });
    }
  }
}
