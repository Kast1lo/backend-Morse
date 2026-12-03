import { cleanText } from '../../common/validation/safe-text';
import { MAX_FILE_NAME } from './materials.constants';

/**
 * A file name as shown and as offered on download: the last path segment only (no "../"),
 * no control, invisible or bidi characters (no "photo<RLO>gpj.exe"), at most 255 units.
 */
export function cleanFileName(raw: string | null | undefined): string {
  const base = (raw ?? '').split(/[/\\]/).pop() ?? '';
  const clean = cleanText(base, MAX_FILE_NAME);
  return clean === '' || clean === '.' || clean === '..' ? 'file' : clean;
}

/** Content-Disposition for a download: always an attachment, the name encoded per RFC 6266. */
export function attachmentHeader(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
