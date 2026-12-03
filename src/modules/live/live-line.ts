/**
 * One person's line in a conversation and the edits to it. Pure functions: no network, no storage.
 *
 * Positions count UTF-16 code units, like JavaScript strings in the browser and here, so the
 * frontend and the server agree on them without converting.
 */

/** Longest line a person can type before it is committed. */
export const MAX_LINE_LENGTH = 4000;

export type Op =
  { at: number; insert: string } | { at: number; delete: number };

export type ApplyResult =
  | { ok: true; text: string }
  | {
      ok: false;
      reason:
        'out_of_range' | 'splits_character' | 'too_long' | 'forbidden_text';
    };

/**
 * Characters that may not be typed:
 * - control characters other than the newline (terminal escapes, NUL...);
 * - bidi overrides and isolates (U+202A-U+202E, U+2066-U+2069), which make text display in a
 *   different order than it was typed ("Trojan Source" style spoofing);
 * - U+FEFF (zero-width no-break space / BOM) and U+2028/U+2029 (JavaScript line terminators).
 * Zero-width joiners stay allowed: family emoji and some scripts need them.
 */
// Matching control characters is the point of this pattern.
const FORBIDDEN =
  // oxlint-disable-next-line no-control-regex
  /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069\u2028\u2029\uFEFF]/;

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** False when `at` falls between the two halves of an emoji or other astral character. */
export function isBoundary(text: string, at: number): boolean {
  if (at <= 0 || at >= text.length) return true;
  return !(isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at)));
}

export function isAllowedText(text: string): boolean {
  return text.isWellFormed() && !FORBIDDEN.test(text);
}

/** Applies the edits in order. Either all of them apply or none does. */
export function applyOps(
  text: string,
  ops: readonly Op[],
  maxLength = MAX_LINE_LENGTH,
): ApplyResult {
  let result = text;
  for (const op of ops) {
    if (op.at > result.length) return { ok: false, reason: 'out_of_range' };
    if (!isBoundary(result, op.at))
      return { ok: false, reason: 'splits_character' };

    if ('insert' in op) {
      if (!isAllowedText(op.insert))
        return { ok: false, reason: 'forbidden_text' };
      if (result.length + op.insert.length > maxLength) {
        return { ok: false, reason: 'too_long' };
      }
      result = result.slice(0, op.at) + op.insert + result.slice(op.at);
    } else {
      const end = op.at + op.delete;
      if (end > result.length) return { ok: false, reason: 'out_of_range' };
      if (!isBoundary(result, end))
        return { ok: false, reason: 'splits_character' };
      result = result.slice(0, op.at) + result.slice(end);
    }
  }
  return { ok: true, text: result };
}
