import { decodeHtml } from './decode-html';
import { readPageMeta } from './page-meta';

describe('readPageMeta', () => {
  const page = 'https://example.com/articles/1';

  it('prefers Open Graph, falls back to <title> and description', () => {
    expect(
      readPageMeta(
        `<html><head><title>T</title><meta name="description" content="D">
         <meta property="og:image" content="/i.png"></head></html>`,
        page,
      ),
    ).toEqual({
      title: 'T',
      description: 'D',
      siteName: null,
      image: 'https://example.com/i.png',
    });
    expect(
      readPageMeta(
        '<meta property="og:title" content="OG &amp; co"><title>T</title>',
        page,
      ).title,
    ).toBe('OG & co');
  });

  it('reads the head only', () => {
    const meta = readPageMeta(
      '<head><title>Head</title></head><body><meta property="og:title" content="Body"></body>',
      page,
    );
    expect(meta.title).toBe('Head');
  });

  it.each([
    'javascript:alert(1)',
    'data:image/png;base64,AAAA',
    'file:///etc/passwd',
  ])('drops picture URLs that are not http(s): %s', (src) => {
    expect(
      readPageMeta(`<meta property="og:image" content="${src}">`, page).image,
    ).toBeNull();
  });

  it('an empty or broken page gives nothing, and no error', () => {
    expect(readPageMeta('', page)).toEqual({
      title: null,
      description: null,
      siteName: null,
      image: null,
    });
    expect(readPageMeta('<<<meta <title', page).title).toBeNull();
  });
});

describe('decodeHtml', () => {
  const privet1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2]);

  it('uses the header charset', () => {
    expect(decodeHtml(privet1251, 'text/html; charset=windows-1251')).toBe(
      'Привет',
    );
  });

  it('or the page meta charset', () => {
    const body = Buffer.concat([
      Buffer.from('<meta charset="windows-1251">'),
      privet1251,
    ]);
    expect(decodeHtml(body, 'text/html')).toContain('Привет');
  });

  it('UTF-8 by default, and for unknown charsets', () => {
    expect(decodeHtml(Buffer.from('Привет'), 'text/html')).toBe('Привет');
    expect(
      decodeHtml(Buffer.from('Привет'), 'text/html; charset=x-made-up'),
    ).toBe('Привет');
  });
});
