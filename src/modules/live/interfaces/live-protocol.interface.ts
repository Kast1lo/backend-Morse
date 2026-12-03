import type { Op } from './live-line.interface';

export interface ConvPayload {
  conv: string;
}

export interface TypePayload {
  conv: string;
  /** The line's sequence number after this batch: the last one the client saw, plus one. */
  seq: number;
  ops: Op[];
  /** Where the author's cursor is after the batch. */
  cursor: number;
}

export interface LineState {
  author: string;
  text: string;
  seq: number;
  cursor: number;
}

export interface Phrase {
  id: string;
  author: string;
  text: string;
  /** When it was committed (ms since epoch): clients show it until at + phrase lifetime. */
  at: number;
}

export type ErrorCode =
  | 'invalid'
  | 'not_found'
  | 'not_joined'
  | 'out_of_sync'
  | 'rejected'
  | 'rate_limited';

export type JoinAck =
  | {
      ok: true;
      conv: string;
      lines: LineState[];
      phrases: Phrase[];
      here: string[];
      phraseTtlMs: number;
    }
  | { error: ErrorCode };

export type TypeAck =
  | { ok: true; seq: number }
  | { error: 'out_of_sync'; line: LineState }
  | { error: Exclude<ErrorCode, 'out_of_sync'> };
