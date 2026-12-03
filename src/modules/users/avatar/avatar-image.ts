import sharp from 'sharp';

/** Avatars are stored as square WebP images of this side, whatever was uploaded. */
export const AVATAR_SIZE = 512;

/** Larger images are refused before decoding: a tiny file can claim a huge size (decompression bomb). */
export const AVATAR_MAX_PIXELS = 40_000_000;

/**
 * Raster formats we decode, detected from the file contents (never from the name or Content-Type).
 * SVG is not here: it is a document that can carry scripts and external references.
 */
const ACCEPTED_FORMATS = new Set(['jpeg', 'png', 'webp', 'gif', 'heif']);

export class UnsupportedImageError extends Error {
  constructor() {
    super('Unsupported or damaged image');
  }
}

/**
 * Re-encodes an upload into a clean avatar: square, AVATAR_SIZE, WebP, first frame only.
 * Re-encoding drops all metadata (EXIF with GPS location, camera serials, comments) and anything
 * appended to the file, so what we serve is pixels we produced ourselves.
 */
export async function toAvatar(input: Buffer): Promise<Buffer> {
  const options: sharp.SharpOptions = {
    limitInputPixels: AVATAR_MAX_PIXELS,
    failOn: 'error',
    // Animated GIF/WebP: only the first frame.
    pages: 1,
  };

  let metadata: sharp.Metadata;
  try {
    metadata = await sharp(input, options).metadata();
  } catch {
    throw new UnsupportedImageError();
  }

  const { format, width, height } = metadata;
  if (
    !format ||
    !ACCEPTED_FORMATS.has(format) ||
    width < 1 ||
    height < 1 ||
    width * height > AVATAR_MAX_PIXELS
  ) {
    throw new UnsupportedImageError();
  }

  try {
    return await sharp(input, options)
      // Applies the EXIF orientation before the metadata is dropped, so phone photos are upright.
      .rotate()
      .resize(AVATAR_SIZE, AVATAR_SIZE, { fit: 'cover', position: 'centre' })
      .webp({ quality: 82 })
      .toBuffer();
  } catch {
    throw new UnsupportedImageError();
  }
}
