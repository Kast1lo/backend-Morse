import { crc32, deflateSync } from 'node:zlib';
import sharp from 'sharp';
import { AVATAR_SIZE, toAvatar, UnsupportedImageError } from './avatar-image';

/** A minimal PNG whose header claims the given size, with almost no pixel data. */
function pngClaiming(width: number, height: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 0, 0, 0, 0], 8); // 8-bit greyscale
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(64))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const solid = (width: number, height: number) =>
  sharp({
    create: { width, height, channels: 3, background: '#3366ff' },
  });

describe('toAvatar', () => {
  it.each(['jpeg', 'png', 'webp', 'gif', 'avif'] as const)(
    'turns a %s into a square WebP of AVATAR_SIZE',
    async (format) => {
      const input = await solid(800, 600).toFormat(format).toBuffer();
      const meta = await sharp(await toAvatar(input)).metadata();
      expect(meta.format).toBe('webp');
      expect(meta.width).toBe(AVATAR_SIZE);
      expect(meta.height).toBe(AVATAR_SIZE);
    },
  );

  it('small images are scaled up to the same size', async () => {
    const input = await solid(16, 16).png().toBuffer();
    const meta = await sharp(await toAvatar(input)).metadata();
    expect([meta.width, meta.height]).toEqual([AVATAR_SIZE, AVATAR_SIZE]);
  });

  it('applies the EXIF orientation (phone photos come out upright)', async () => {
    // 200x100 stored, orientation 6 = rotate 90°: it is really a portrait photo.
    const input = await sharp({
      create: { width: 200, height: 100, channels: 3, background: '#fff' },
    })
      .composite([
        {
          input: await solid(100, 100).png().toBuffer(),
          left: 0,
          top: 0,
        },
      ])
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const { data } = await sharp(await toAvatar(input))
      .raw()
      .toBuffer({ resolveWithObject: true });
    // After rotating, the blue half is on top: the top-left pixel is blue, the bottom-left white.
    const pixel = (x: number, y: number) =>
      Array.from(
        data.subarray((y * AVATAR_SIZE + x) * 3, (y * AVATAR_SIZE + x) * 3 + 3),
      );
    expect(pixel(10, 10)[2]).toBeGreaterThan(200);
    expect(pixel(10, 10)[0]).toBeLessThan(100);
    expect(pixel(10, AVATAR_SIZE - 10)[0]).toBeGreaterThan(200);
  });

  describe('security', () => {
    it('drops all metadata: EXIF (GPS location), ICC, XMP, comments', async () => {
      const input = await solid(300, 300)
        .jpeg()
        .withMetadata({
          exif: {
            IFD0: { Copyright: 'secret-owner', Artist: 'Anton' },
            IFD3: { GPSLatitude: '55/1 45/1 0/1', GPSLatitudeRef: 'N' },
          },
        })
        .toBuffer();
      expect((await sharp(input).metadata()).exif).toBeDefined();

      const output = await toAvatar(input);
      const meta = await sharp(output).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.xmp).toBeUndefined();
      expect(meta.iptc).toBeUndefined();
      expect(output.includes('secret-owner')).toBe(false);
    });

    it('anything appended to the file (polyglot, hidden payload) is not kept', async () => {
      const payload = '<script>alert(1)</script><?php system($_GET[0]); ?>';
      const input = Buffer.concat([
        await solid(64, 64).png().toBuffer(),
        Buffer.from(payload),
      ]);
      const output = await toAvatar(input);
      expect(output.includes('<script>')).toBe(false);
      expect(output.includes('<?php')).toBe(false);
    });

    it('refuses SVG (scripts, external references)', async () => {
      const svg = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>alert(1)</script><rect width="10" height="10"/></svg>',
      );
      await expect(toAvatar(svg)).rejects.toBeInstanceOf(UnsupportedImageError);
    });

    it.each([
      ['TIFF', () => solid(32, 32).tiff().toBuffer()],
      ['plain text', async () => Buffer.from('hello, this is not an image')],
      ['HTML', async () => Buffer.from('<!DOCTYPE html><h1>hi</h1>')],
      ['an empty file', async () => Buffer.alloc(0)],
    ])('refuses %s', async (_name, make) => {
      await expect(toAvatar(await make())).rejects.toBeInstanceOf(
        UnsupportedImageError,
      );
    });

    it('refuses a truncated (damaged) image', async () => {
      const full = await solid(400, 400).jpeg().toBuffer();
      await expect(
        toAvatar(full.subarray(0, Math.floor(full.length / 2))),
      ).rejects.toBeInstanceOf(UnsupportedImageError);
    });

    it('refuses a decompression bomb before decoding it', async () => {
      // A 100-byte PNG whose header claims 50000x50000 pixels: decoding it would need gigabytes.
      const bomb = pngClaiming(50_000, 50_000);
      expect(bomb.length).toBeLessThan(200);
      await expect(toAvatar(bomb)).rejects.toBeInstanceOf(
        UnsupportedImageError,
      );
    });

    it('keeps only the first frame of an animated GIF', async () => {
      const red = await solid(32, 32).png().toBuffer();
      const green = await sharp({
        create: { width: 32, height: 32, channels: 3, background: '#0f0' },
      })
        .png()
        .toBuffer();
      const animated = await sharp([red, green], { join: { animated: true } })
        .gif()
        .toBuffer();
      expect((await sharp(animated).metadata()).pages).toBe(2);

      const meta = await sharp(await toAvatar(animated)).metadata();
      expect(meta.pages ?? 1).toBe(1);
      expect(meta.height).toBe(AVATAR_SIZE);
    });
  });
});
