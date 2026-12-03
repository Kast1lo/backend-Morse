import type { PreviewSize } from './interfaces/material.interface';

export const MATERIALS_QUEUE = 'materials';

export const UPLOADS_PATH = '/api/materials/uploads';

/** Longest side of the preview images, in pixels. */
export const PREVIEW_SIDES: Record<PreviewSize, number> = {
  thumb: 320,
  large: 1600,
};

/** Images larger than this are kept but get no preview: decoding them would cost too much. */
export const MAX_PREVIEW_SOURCE_BYTES = 50 * 1024 * 1024;

/** Refused before decoding: a small file can claim a huge size (decompression bomb). */
export const MAX_PREVIEW_PIXELS = 100_000_000;

/** Materials per page in a conversation's library. */
export const PAGE_SIZE = 50;

export const MAX_FILE_NAME = 255;
export const MAX_URL_LENGTH = 2048;

export const previewKey = (id: string, size: PreviewSize) =>
  `previews/${id}/${size}.webp`;

/** Every storage object a material may have: the file, tus bookkeeping, previews. */
export const objectKeys = (id: string) => [
  id,
  `${id}.info`,
  `${id}.part`,
  previewKey(id, 'thumb'),
  previewKey(id, 'large'),
];
