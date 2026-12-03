import { registerDecorator, type ValidationOptions } from 'class-validator';

/**
 * Characters never allowed in user-visible text:
 * - control characters (except newline in multi-line fields),
 * - zero-width and invisible characters (U+200B-U+200D, U+2060-U+2064, U+FEFF), used to make
 *   look-alike names,
 * - bidirectional overrides and isolates (U+202A-U+202E, U+2066-U+2069), which can flip how text
 *   reads on screen ("Trojan Source" style spoofing).
 */
const INVISIBLE_OR_BIDI =
  /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
// Matching control characters is the whole point of these two patterns.
// oxlint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F]/;
// oxlint-disable-next-line no-control-regex
const CONTROL_OR_NEWLINE = /[\u0000-\u001F\u007F-\u009F]/;

export function hasUnsafeCharacters(
  text: string,
  { multiline = false } = {},
): boolean {
  return (
    INVISIBLE_OR_BIDI.test(text) ||
    (multiline ? CONTROL : CONTROL_OR_NEWLINE).test(text)
  );
}

/** Rejects control, invisible and bidi-override characters. */
export function IsSafeText(
  config: { multiline?: boolean } = {},
  options?: ValidationOptions,
) {
  return (object: object, propertyName: string) =>
    registerDecorator({
      name: 'isSafeText',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} contains characters that are not allowed`,
        ...options,
      },
      validator: {
        validate: (value: unknown) =>
          typeof value !== 'string' || !hasUnsafeCharacters(value, config),
      },
    });
}

/**
 * Trims strings, turns Windows line endings into \n, and empty strings into null ("clear this field").
 * Other values pass unchanged.
 */
export const trimToNull = ({ value }: { value: unknown }) => {
  if (typeof value !== 'string') return value;
  const trimmed = value.replace(/\r\n/g, '\n').trim();
  return trimmed === '' ? null : trimmed;
};

const INVISIBLE_OR_BIDI_ALL = new RegExp(INVISIBLE_OR_BIDI.source, 'g');
const CONTROL_OR_NEWLINE_ALL = new RegExp(CONTROL_OR_NEWLINE.source, 'g');

/**
 * Makes text from outside (a file name, a web page title) safe to show: invisible and bidi
 * characters removed, control characters and line breaks turned into spaces, runs of spaces
 * collapsed, cut to `maxLength` UTF-16 units without splitting a character. '' if nothing is left.
 */
export function cleanText(text: string, maxLength: number): string {
  let clean = text
    .toWellFormed()
    .normalize('NFC')
    .replace(INVISIBLE_OR_BIDI_ALL, '')
    .replace(CONTROL_OR_NEWLINE_ALL, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (clean.length > maxLength) {
    clean = clean.slice(0, maxLength);
    // A high surrogate left alone at the end means a character was cut in half.
    if (/[\uD800-\uDBFF]$/.test(clean)) clean = clean.slice(0, -1);
    clean = clean.trimEnd();
  }
  return clean;
}
