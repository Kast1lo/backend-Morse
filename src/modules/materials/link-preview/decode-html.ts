/** Charset from a Content-Type header or the page's own <meta charset> (first 2 KB). */
function charsetOf(body: Buffer, contentType: string): string {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType)?.[1];
  if (fromHeader) return fromHeader;
  const head = body.subarray(0, 2048).toString('latin1');
  return /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
}

/** Page bytes to text in their declared encoding (windows-1251 is still common), UTF-8 if unknown. */
export function decodeHtml(body: Buffer, contentType: string): string {
  try {
    return new TextDecoder(charsetOf(body, contentType)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}
