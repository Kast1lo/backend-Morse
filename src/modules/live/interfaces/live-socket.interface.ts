import type { Socket } from 'socket.io';
import type { PublicUser } from '../../users/interfaces/user.interface';
import type { TokenBucket } from '../token-bucket';

export interface LiveSocketData {
  user: PublicUser;
  sessionId: string | undefined;
  /** The user's "show online status" setting, read when the socket connected. */
  showOnline: boolean;
  checkedAt: number;
  convs: Set<string>;
  /** Typing batches: the frontend sends ~25 a second while someone types fast. */
  typing: TokenBucket;
  /** join / leave. */
  control: TokenBucket;
  strikes: number;
}

export type LiveSocket = Socket & { data: Partial<LiveSocketData> };
