import { cleanText } from '../../common/validation/safe-text';
import { bullConnection } from '../../core/queue/queue.module';
import { attachmentHeader, cleanFileName } from './file-name';
import { sniffImage } from './image-sniff';
import { normalizeLink } from './materials.service';
import { quotaBytes } from './quota';
import { singleByteRange } from './range';
import { uuid7 } from './uuid7';

describe('cleanText', () => {
  it('removes invisible and bidi characters, turns controls into spaces, collapses', () => {
    expect(cleanText('  a\u202Eb\u200Bc\u0000d\r\n e  ', 100)).toBe('abc d e');
  });

  it('cuts without splitting a character', () => {
    expect(cleanText('ab😀', 3)).toBe('ab');
    expect(cleanText('abcdef', 3)).toBe('abc');
  });

  it('repairs lone surrogates', () => {
    expect(cleanText('a\uD800b', 10).isWellFormed()).toBe(true);
  });
});

describe('cleanFileName / attachmentHeader', () => {
  it.each([
    ['report.pdf', 'report.pdf'],
    ['../../etc/passwd', 'passwd'],
    ['dir\\sub\\x.txt', 'x.txt'],
    ['photo\u202Egpj.exe', 'photogpj.exe'],
    ['..', 'file'],
    [null, 'file'],
    ['x'.repeat(300), 'x'.repeat(255)],
  ])('%j → %j', (raw, clean) => {
    expect(cleanFileName(raw)).toBe(clean);
  });

  it('keeps headers safe: ASCII fallback plus the exact UTF-8 name', () => {
    expect(attachmentHeader('отчёт "1".pdf')).toBe(
      `attachment; filename="_____ _1_.pdf"; filename*=UTF-8''${encodeURIComponent('отчёт "1".pdf')}`,
    );
  });
});

describe('sniffImage', () => {
  it.each([
    ['jpeg', [0xff, 0xd8, 0xff, 0xe0]],
    ['png', [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]],
  ])('%s', (format, bytes) => {
    expect(sniffImage(Buffer.from(bytes))).toBe(format);
  });

  it('gif, webp, avif, heif', () => {
    expect(sniffImage(Buffer.from('GIF89a....'))).toBe('gif');
    expect(sniffImage(Buffer.from('RIFF\0\0\0\0WEBPVP8 '))).toBe('webp');
    expect(sniffImage(Buffer.from('\0\0\0\x1cftypavif'))).toBe('avif');
    expect(sniffImage(Buffer.from('\0\0\0\x18ftypheic'))).toBe('heif');
  });

  it.each([
    '<svg xmlns="http://www.w3.org/2000/svg"/>',
    '%PDF-1.7',
    'MZ\x90\0',
    '',
    'GIF',
  ])('not an image: %j', (text) => {
    expect(sniffImage(Buffer.from(text))).toBeNull();
  });
});

describe('normalizeLink', () => {
  it('normalises http(s) links', () => {
    expect(normalizeLink('  HTTPS://Example.COM/a b ')).toBe(
      'https://example.com/a%20b',
    );
  });

  it.each(['javascript:alert(1)', 'mailto:a@b.c', 'https://u:p@x.io/', 'nope'])(
    'refuses %s',
    (url) => {
      expect(() => normalizeLink(url)).toThrow();
    },
  );
});

describe('quotaBytes', () => {
  const now = new Date('2026-12-03T12:00:00Z');
  it('Free unless Pro is still running', () => {
    expect(quotaBytes(null, now, 500, 20480)).toEqual({
      limit: 500 * 1024 * 1024,
      plan: 'free',
    });
    expect(quotaBytes(new Date('2026-12-04'), now, 500, 20480)).toEqual({
      limit: 20480 * 1024 * 1024,
      plan: 'pro',
    });
    expect(quotaBytes(new Date('2026-12-01'), now, 500, 20480).plan).toBe(
      'free',
    );
  });
});

describe('singleByteRange', () => {
  it.each(['bytes=0-99', 'bytes=100-', 'bytes=-500'])('passes %s', (h) => {
    expect(singleByteRange(h)).toBe(h);
  });

  it.each([
    undefined,
    '',
    'bytes=0-1,5-6',
    'items=0-1',
    'bytes=a-b',
    'bytes=-',
    `bytes=0-${'9'.repeat(20)}`,
  ])('ignores %j', (h) => {
    expect(singleByteRange(h)).toBeUndefined();
  });
});

describe('uuid7', () => {
  it('is a version 7 UUID, ordered by time', () => {
    const a = uuid7(1_000_000);
    const b = uuid7(2_000_000);
    expect(a).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(a < b).toBe(true);
    expect(uuid7()).not.toBe(uuid7());
  });
});

describe('bullConnection', () => {
  it('reads host, port, password and database from REDIS_URL', () => {
    expect(bullConnection('redis://:p%40ss@redis.local:6380/2')).toMatchObject({
      host: 'redis.local',
      port: 6380,
      password: 'p@ss',
      db: 2,
      maxRetriesPerRequest: null,
    });
  });
});
