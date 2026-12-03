/**
 * A single byte range from a Range header ("bytes=0-99", "bytes=100-", "bytes=-500"), passed on
 * to storage. Anything else (several ranges, other units, junk) means the whole file.
 */
export function singleByteRange(
  header: string | undefined,
): string | undefined {
  if (!header) return undefined;
  return /^bytes=(\d{1,15}-\d{0,15}|-\d{1,15})$/.test(header.trim())
    ? header.trim()
    : undefined;
}
