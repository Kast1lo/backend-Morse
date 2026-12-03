import sharp from 'sharp';
import type { ImagePreviews } from './interfaces/material.interface';
import { MAX_PREVIEW_PIXELS, PREVIEW_SIDES } from './materials.constants';

/**
 * Two WebP previews of an image, re-encoded by us: metadata (EXIF location...) and anything
 * appended to the file are gone, animations keep their first frame. Throws on damaged images.
 */
export async function makePreviews(input: Buffer): Promise<ImagePreviews> {
  const options: sharp.SharpOptions = {
    limitInputPixels: MAX_PREVIEW_PIXELS,
    failOn: 'error',
    pages: 1,
  };
  const render = (side: number) =>
    sharp(input, options)
      .rotate()
      .resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer({ resolveWithObject: true });

  const large = await render(PREVIEW_SIDES.large);
  const thumb = await render(PREVIEW_SIDES.thumb);
  const meta = await sharp(input, options).metadata();
  // Width and height as people see the picture: EXIF rotation applied.
  const turned = (meta.orientation ?? 1) >= 5;
  return {
    large: large.data,
    thumb: thumb.data,
    width: (turned ? meta.height : meta.width) ?? large.info.width,
    height: (turned ? meta.width : meta.height) ?? large.info.height,
  };
}
