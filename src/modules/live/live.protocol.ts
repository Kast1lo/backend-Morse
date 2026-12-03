import { isUUID } from 'class-validator';
import { MAX_LINE_LENGTH } from './live-line';
import type { Op } from './interfaces/live-line.interface';
import type {
  ConvPayload,
  TypePayload,
} from './interfaces/live-protocol.interface';

/**
 * The live protocol, shared in spirit with the frontend (keep the two in step).
 *
 * client → server (with an acknowledgement callback):
 *   join  { conv }                      → JoinAck
 *   leave { conv }                      → { ok: true }
 *   type  { conv, seq, ops, cursor }    → TypeAck
 *
 * server → client:
 *   typed     { conv, author, seq, ops, cursor }   someone's line changed
 *   committed { conv, author, id, text, at, seq }  a line was finished (10 s without typing)
 *   presence  { conv, user, here }                  someone opened or left the conversation
 *   removed   { conv }                              you are no longer in it (left, removed, deleted)
 *   material  { conv, id, change }                  the library changed: added | updated | removed
 *
 * Staying in sync (bad networks, reconnects, several servers):
 * - Every line has a seq that grows by exactly 1 with each accepted batch and with its commit.
 *   A client that sees a typed/committed seq other than last + 1 for an author has missed
 *   something and sends `join` again: join is idempotent and answers with a fresh snapshot
 *   (lines, phrases, who is here) without telling anyone.
 * - After reconnecting, the client joins its open conversations again. Everything that
 *   matters lives in Redis, so the snapshot is complete, on whichever server it lands.
 * - A batch whose ack never came (the connection dropped) is sent again with the same seq.
 *   If it had been applied, the answer is out_of_sync with the line at that seq: the client
 *   compares texts and goes on. The author's own unsent text is rebased on the returned line.
 * - A dropped connection is "left" for the others only after LIVE_PRESENCE_GRACE_MS.
 */
export const LiveEvent = {
  Join: 'join',
  Leave: 'leave',
  Type: 'type',
  Typed: 'typed',
  Committed: 'committed',
  Presence: 'presence',
  Removed: 'removed',
  Material: 'material',
} as const;

/** Most edits in one batch. The frontend sends a batch every ~40 ms, so a few are typical. */
export const MAX_OPS_PER_BATCH = 64;
/** seq is a per-line counter: plenty of room, and it stays a safe integer everywhere. */
export const MAX_SEQ = 2 ** 31 - 1;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  Object.getPrototypeOf(value) === Object.prototype;

const hasOnlyKeys = (value: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(value).every((key) => keys.includes(key));

const isIndex = (value: unknown, max: number): value is number =>
  Number.isSafeInteger(value) &&
  (value as number) >= 0 &&
  (value as number) <= max;

/** `{ conv }` with a UUID, nothing else. */
export function parseConv(raw: unknown): ConvPayload | null {
  if (!isPlainObject(raw) || !hasOnlyKeys(raw, ['conv'])) return null;
  return typeof raw.conv === 'string' && isUUID(raw.conv)
    ? { conv: raw.conv }
    : null;
}

function parseOp(raw: unknown): Op | null {
  if (!isPlainObject(raw) || !isIndex(raw.at, MAX_LINE_LENGTH)) return null;
  if ('insert' in raw) {
    if (!hasOnlyKeys(raw, ['at', 'insert'])) return null;
    const { insert } = raw;
    return typeof insert === 'string' &&
      insert.length > 0 &&
      insert.length <= MAX_LINE_LENGTH
      ? { at: raw.at, insert }
      : null;
  }
  if ('delete' in raw) {
    if (!hasOnlyKeys(raw, ['at', 'delete'])) return null;
    return isIndex(raw.delete, MAX_LINE_LENGTH) && raw.delete > 0
      ? { at: raw.at, delete: raw.delete }
      : null;
  }
  return null;
}

/**
 * Strict: unknown fields, wrong types and out-of-range numbers make the whole batch invalid.
 * The author is never part of the payload: it is always the signed-in user of the socket.
 */
export function parseType(raw: unknown): TypePayload | null {
  if (
    !isPlainObject(raw) ||
    !hasOnlyKeys(raw, ['conv', 'seq', 'ops', 'cursor'])
  )
    return null;
  const { conv, seq, ops, cursor } = raw;
  if (typeof conv !== 'string' || !isUUID(conv)) return null;
  if (
    !Number.isSafeInteger(seq) ||
    (seq as number) < 1 ||
    (seq as number) > MAX_SEQ
  )
    return null;
  if (!isIndex(cursor, MAX_LINE_LENGTH)) return null;
  if (!Array.isArray(ops) || ops.length > MAX_OPS_PER_BATCH) return null;
  const parsed: Op[] = [];
  for (const op of ops) {
    const one = parseOp(op);
    if (!one) return null;
    parsed.push(one);
  }
  return { conv, seq: seq as number, ops: parsed, cursor };
}
