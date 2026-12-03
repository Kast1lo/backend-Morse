import { AsyncLocalStorage } from 'node:async_hooks';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { HttpException, Inject, Injectable, Logger } from '@nestjs/common';
import { S3Store } from '@tus/s3-store';
import { Server as TusServer } from '@tus/server';
import { EVENTS } from '@tus/utils';
import type { Redis } from 'ioredis';
import { REDIS } from '../../core/redis/redis.constants';
import { StorageService } from '../../core/storage/storage.service';
import { MaterialsService } from './materials.service';
import { UPLOADS_PATH } from './materials.constants';
import { RedisLocker } from './redis-locker';
import { uuid7 } from './uuid7';

/** tus wants errors as { status_code, body }. */
const tusError = (status_code: number, message: string) => ({
  status_code,
  body: `${message}\n`,
});

/**
 * Resumable uploads (tus protocol): a file is sent in chunks and an interrupted upload continues
 * where it stopped, from any server. Bytes go straight to object storage (S3 multipart).
 *
 * POST creates an upload (metadata: conversationId, filename; Upload-Length required), and
 * reserves its size in the uploader's quota. Only the uploader can then send (PATCH), check
 * (HEAD) or cancel (DELETE) it. When the last byte arrives, the file is checked in the background.
 */
@Injectable()
export class UploadsService {
  private readonly logger = new Logger(UploadsService.name);
  private readonly requests = new AsyncLocalStorage<{ userId: string }>();
  readonly tus: TusServer;

  constructor(
    private readonly materials: MaterialsService,
    storage: StorageService,
    @Inject(REDIS) redis: Redis,
  ) {
    const { bucket, ...s3 } = storage.s3Config;
    this.tus = new TusServer({
      path: UPLOADS_PATH,
      datastore: new S3Store({
        partSize: 8 * 1024 * 1024,
        s3ClientConfig: { ...s3, bucket },
      }),
      locker: new RedisLocker(redis),
      relativeLocation: true,
      // Never let a request say which host or scheme to put in Location.
      respectForwardedHeaders: false,
      maxSize: materials.maxQuotaBytes,
      namingFunction: () => uuid7(),
      disableTerminationForFinishedUploads: true,
      onIncomingRequest: async (req, id) => {
        if (req.method === 'POST') return;
        if (!(await this.materials.canTouchUpload(this.userId(), id))) {
          throw tusError(404, 'Upload not found');
        }
      },
      onUploadCreate: async (_req, upload) => {
        const meta = upload.metadata ?? {};
        try {
          await this.materials.startUpload(
            this.userId(),
            upload.id,
            meta.conversationId ?? '',
            meta.filename,
            upload.size ?? NaN,
          );
        } catch (error) {
          throw toTusError(error);
        }
        // Nothing the client sent is kept with the bytes: the name lives in the database.
        return { metadata: {} };
      },
      onUploadFinish: async (_req, upload) => {
        await this.materials.finishUpload(upload.id);
        return {};
      },
      // Our own failures never reach the client with their details.
      onResponseError: (_req, error) => {
        if ('status_code' in error && typeof error.status_code === 'number') {
          return undefined;
        }
        this.logger.error({ err: error }, 'Upload failed');
        return tusError(500, 'Upload failed');
      },
    });
    // Cancelled by the uploader: the material and its reserved space go.
    this.tus.on(EVENTS.POST_TERMINATE, (_req, _res, id) => {
      void this.materials.cancelUpload(id).catch((error: unknown) => {
        this.logger.error({ err: error }, 'Cancelling an upload failed');
      });
    });
  }

  /** Hands a request to tus on behalf of a signed-in user. */
  handle(
    userId: string,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    return this.requests.run({ userId }, () => this.tus.handle(req, res));
  }

  /** Drops an unfinished upload's parts in storage (S3 multipart). Missing ones are fine. */
  async abort(id: string): Promise<void> {
    try {
      await this.tus.datastore.remove(id);
    } catch {
      // Finished uploads and already removed ones have nothing to abort.
    }
  }

  private userId(): string {
    const context = this.requests.getStore();
    if (!context) throw tusError(401, 'Unauthorized');
    return context.userId;
  }
}

function toTusError(error: unknown) {
  if (error instanceof HttpException) {
    return tusError(error.getStatus(), error.message);
  }
  return error;
}
