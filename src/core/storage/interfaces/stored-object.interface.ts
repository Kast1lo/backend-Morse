import type { Readable } from 'node:stream';

export interface StoredObject {
  body: Readable;
  contentType: string | undefined;
  contentLength: number | undefined;
  /** Set when a range was asked for: "bytes 0-99/1234". */
  contentRange?: string;
}
