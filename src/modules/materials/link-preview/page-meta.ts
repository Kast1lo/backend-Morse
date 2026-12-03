import { Parser } from 'htmlparser2';
import type { PageMeta } from '../interfaces/material.interface';

/**
 * Title, description, site name and picture of an HTML page, from Open Graph tags and <title>.
 * Only the document head is read; nothing is executed. Text comes back raw: clean it before use.
 */
export function readPageMeta(html: string, pageUrl: string): PageMeta {
  const meta = new Map<string, string>();
  let title = '';
  let inTitle = false;
  let done = false;

  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (done) return;
        if (name === 'title') inTitle = true;
        if (name === 'meta') {
          const key = (attrs.property ?? attrs.name ?? '').toLowerCase();
          if (key && attrs.content !== undefined && !meta.has(key)) {
            meta.set(key, attrs.content);
          }
        }
        if (name === 'body') done = true;
      },
      ontext(text) {
        if (inTitle && !done && title.length < 1000) title += text;
      },
      onclosetag(name) {
        if (name === 'title') inTitle = false;
        if (name === 'head') done = true;
      },
    },
    {
      decodeEntities: true,
      lowerCaseTags: true,
      lowerCaseAttributeNames: true,
    },
  );
  parser.write(html);
  parser.end();

  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = meta.get(key)?.trim();
      if (value) return value;
    }
    return null;
  };
  return {
    title: pick('og:title', 'twitter:title') ?? (title.trim() || null),
    description: pick('og:description', 'twitter:description', 'description'),
    siteName: pick('og:site_name', 'application-name'),
    image: absoluteHttpUrl(
      pick('og:image:secure_url', 'og:image', 'twitter:image'),
      pageUrl,
    ),
  };
}

function absoluteHttpUrl(value: string | null, base: string): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}
