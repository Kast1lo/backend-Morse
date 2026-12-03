import type Redis from 'ioredis';
import type { Phrase } from './live-protocol.interface';

export interface CommittedLine {
  conv: string;
  phrase: Phrase;
  /** The line's seq after the commit (its text is now empty). */
  seq: number;
}

/** The Redis client with the live Lua scripts defined on it (live-state.service.ts). */
export type LiveRedis = Redis & {
  liveWrite(
    line: string,
    idle: string,
    ...args: (string | number)[]
  ): Promise<number>;
  liveCommit(
    line: string,
    idle: string,
    said: string,
    ...args: (string | number)[]
  ): Promise<[string, number] | null>;
};
