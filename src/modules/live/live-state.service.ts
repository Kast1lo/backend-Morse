import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type Redis from 'ioredis';
import { REDIS } from '../../core/redis/redis.constants';
import type { LineState, Phrase } from './live.protocol';

/**
 * Where lines live while people type: Redis only, never the database.
 *
 *   live:line:<conv>:<user>   hash { text, seq, cursor }   the line being typed
 *   live:idle                 zset "<conv>:<user>" → last typing time, lines waiting to be committed
 *   live:said:<conv>          zset phrase JSON → commit time, committed phrases for PHRASE_TTL only
 *
 * Writes and commits are Lua scripts: Redis runs each one atomically, so two tabs of the same
 * user, or two server instances sweeping at once, cannot interleave inside one.
 */
const LINE_TTL_SEC = 60 * 60;
const IDLE_KEY = 'live:idle';
const SWEEP_BATCH = 200;

const lineKey = (conv: string, user: string) => `live:line:${conv}:${user}`;
const saidKey = (conv: string) => `live:said:${conv}`;

/**
 * Compare-and-set: writes the line only if its seq is still the one the change was based on.
 * KEYS: line, idle. ARGV: expectedSeq, newSeq, text, cursor, now, member, ttlSec, typed (1/0).
 * Returns -1 when written, else the current seq.
 */
const WRITE = `
local current = tonumber(redis.call('HGET', KEYS[1], 'seq') or '0')
if current ~= tonumber(ARGV[1]) then return current end
redis.call('HSET', KEYS[1], 'text', ARGV[3], 'seq', ARGV[2], 'cursor', ARGV[4])
redis.call('EXPIRE', KEYS[1], ARGV[7])
if ARGV[8] == '1' then
  if ARGV[3] == '' then
    redis.call('ZREM', KEYS[2], ARGV[6])
  else
    redis.call('ZADD', KEYS[2], ARGV[5], ARGV[6])
  end
end
return -1
`;

/**
 * Commits one idle line, once: the ZREM decides which caller wins.
 * KEYS: line, idle, said. ARGV: member, cutoff, now, phraseTtlMs, phrase id, author.
 * Returns { text, newSeq } or nil.
 */
const COMMIT = `
local at = redis.call('ZSCORE', KEYS[2], ARGV[1])
if not at or tonumber(at) > tonumber(ARGV[2]) then return nil end
if redis.call('ZREM', KEYS[2], ARGV[1]) == 0 then return nil end
local text = redis.call('HGET', KEYS[1], 'text')
if not text or text == '' then return nil end
local seq = tonumber(redis.call('HGET', KEYS[1], 'seq') or '0') + 1
redis.call('HSET', KEYS[1], 'text', '', 'seq', seq, 'cursor', 0)
local now = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])
local phrase = cjson.encode({ id = ARGV[5], author = ARGV[6], text = text, at = now })
redis.call('ZADD', KEYS[3], now, phrase)
redis.call('ZREMRANGEBYSCORE', KEYS[3], '-inf', now - ttl)
redis.call('PEXPIRE', KEYS[3], ttl)
return { text, seq }
`;

type LiveRedis = Redis & {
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

export interface CommittedLine {
  conv: string;
  phrase: Phrase;
  /** The line's seq after the commit (its text is now empty). */
  seq: number;
}

@Injectable()
export class LiveStateService {
  private readonly redis: LiveRedis;

  constructor(@Inject(REDIS) redis: Redis) {
    if (!('liveWrite' in redis)) {
      redis.defineCommand('liveWrite', { numberOfKeys: 2, lua: WRITE });
      redis.defineCommand('liveCommit', { numberOfKeys: 3, lua: COMMIT });
    }
    this.redis = redis as LiveRedis;
  }

  async getLine(conv: string, author: string): Promise<LineState> {
    const row = await this.redis.hgetall(lineKey(conv, author));
    return {
      author,
      text: row.text ?? '',
      seq: Number(row.seq ?? 0),
      cursor: Number(row.cursor ?? 0),
    };
  }

  /**
   * Stores the line if nobody changed it since `expectedSeq`. `typed` (the text changed) restarts
   * the idle timer; a cursor move alone does not, so a line is not kept open by arrow keys.
   */
  async write(
    conv: string,
    author: string,
    change: { expectedSeq: number; seq: number; text: string; cursor: number },
    typed: boolean,
    now: number,
  ): Promise<{ ok: true } | { ok: false; current: LineState }> {
    const result = await this.redis.liveWrite(
      lineKey(conv, author),
      IDLE_KEY,
      change.expectedSeq,
      change.seq,
      change.text,
      change.cursor,
      now,
      `${conv}:${author}`,
      LINE_TTL_SEC,
      typed ? 1 : 0,
    );
    return result === -1
      ? { ok: true }
      : { ok: false, current: await this.getLine(conv, author) };
  }

  /** Lines that are not empty, and phrases committed within the last `phraseTtlMs`. */
  async snapshot(
    conv: string,
    members: readonly string[],
    now: number,
    phraseTtlMs: number,
  ): Promise<{ lines: LineState[]; phrases: Phrase[] }> {
    const lines = (
      await Promise.all(members.map((m) => this.getLine(conv, m)))
    ).filter((line) => line.text !== '' || line.seq > 0);
    const raw = await this.redis.zrangebyscore(
      saidKey(conv),
      now - phraseTtlMs,
      '+inf',
    );
    const phrases = raw.map((json) => JSON.parse(json) as Phrase);
    return { lines, phrases };
  }

  /** Commits every line idle since before `now - idleMs`. Safe to run on several servers at once. */
  async commitIdle(
    now: number,
    idleMs: number,
    phraseTtlMs: number,
  ): Promise<CommittedLine[]> {
    const cutoff = now - idleMs;
    const members = await this.redis.zrangebyscore(
      IDLE_KEY,
      '-inf',
      cutoff,
      'LIMIT',
      0,
      SWEEP_BATCH,
    );
    const committed: CommittedLine[] = [];
    for (const member of members) {
      const [conv, author] = member.split(':');
      const id = randomUUID();
      const result = await this.redis.liveCommit(
        lineKey(conv, author),
        IDLE_KEY,
        saidKey(conv),
        member,
        cutoff,
        now,
        phraseTtlMs,
        id,
        author,
      );
      if (result) {
        const [text, seq] = result;
        committed.push({ conv, phrase: { id, author, text, at: now }, seq });
      }
    }
    return committed;
  }
}
