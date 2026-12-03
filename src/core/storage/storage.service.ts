import type { Readable } from 'node:stream';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadBucketCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  type S3ClientConfig,
} from '@aws-sdk/client-s3';
import { NodeEnv, type EnvironmentVariables } from '../config/env.validation';
import type { StoredObject } from './interfaces/stored-object.interface';

/**
 * Private object storage over the S3 API: RustFS locally, Selectel S3 in production.
 * The bucket is never public: files reach users only through API endpoints that check access.
 */
@Injectable()
export class StorageService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(StorageService.name);
  private readonly client: S3Client;
  private readonly bucket: string;
  private readonly isProduction: boolean;
  private readonly clientConfig: S3ClientConfig;

  constructor(config: ConfigService<EnvironmentVariables, true>) {
    this.bucket = config.get('S3_BUCKET', { infer: true });
    this.isProduction =
      config.get('NODE_ENV', { infer: true }) === NodeEnv.Production;
    this.clientConfig = {
      endpoint: config.get('S3_ENDPOINT', { infer: true }),
      region: config.get('S3_REGION', { infer: true }),
      credentials: {
        accessKeyId: config.get('S3_ACCESS_KEY', { infer: true }),
        secretAccessKey: config.get('S3_SECRET_KEY', { infer: true }),
      },
      // Bucket in the path (http://host/bucket/key): works with RustFS and Selectel alike.
      forcePathStyle: true,
    };
    this.client = new S3Client(this.clientConfig);
  }

  /** Connection settings, for libraries that talk to the same bucket themselves (tus uploads). */
  get s3Config(): S3ClientConfig & { bucket: string } {
    return { ...this.clientConfig, bucket: this.bucket };
  }

  /** Outside production, creates the bucket on first start. In production it must already exist. */
  async onModuleInit(): Promise<void> {
    if (await this.bucketExists()) return;
    if (this.isProduction) {
      throw new Error(`Storage bucket "${this.bucket}" does not exist`);
    }
    await this.client.send(new CreateBucketCommand({ Bucket: this.bucket }));
    this.logger.log(`Created storage bucket "${this.bucket}"`);
  }

  onModuleDestroy(): void {
    this.client.destroy();
  }

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
      }),
    );
  }

  /** The object, or null when there is no such key. */
  async get(key: string): Promise<StoredObject | null> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key }),
      );
      return {
        body: res.Body as Readable,
        contentType: res.ContentType,
        contentLength: res.ContentLength,
      };
    } catch (e) {
      if (e instanceof NoSuchKey) return null;
      throw e;
    }
  }

  /**
   * The object or part of it. `range` is an HTTP Range header ("bytes=0-99"), passed to storage
   * as is: storage parses it. 'unsatisfiable' when the range lies outside the object.
   */
  async getRange(
    key: string,
    range?: string,
  ): Promise<StoredObject | 'unsatisfiable' | null> {
    try {
      const res = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: range }),
      );
      return {
        body: res.Body as Readable,
        contentType: res.ContentType,
        contentLength: res.ContentLength,
        contentRange: res.ContentRange,
      };
    } catch (e) {
      if (e instanceof NoSuchKey) return null;
      if ((e as { name?: string }).name === 'InvalidRange')
        return 'unsatisfiable';
      throw e;
    }
  }

  /** The first `bytes` bytes of an object (fewer if it is shorter), or null if it does not exist. */
  async readStart(key: string, bytes: number): Promise<Buffer | null> {
    const part = await this.getRange(key, `bytes=0-${bytes - 1}`);
    if (part === null) return null;
    if (part === 'unsatisfiable') return Buffer.alloc(0);
    return Buffer.concat(await part.body.toArray());
  }

  /** The whole object, or null if it does not exist. Callers check the size first. */
  async readAll(key: string): Promise<Buffer | null> {
    const object = await this.get(key);
    if (!object) return null;
    return Buffer.concat(await object.body.toArray());
  }

  /** Deletes many keys (missing ones are fine), in batches of 1000. */
  async deleteMany(keys: readonly string[]): Promise<void> {
    for (let i = 0; i < keys.length; i += 1000) {
      await this.client.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: {
            Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })),
            Quiet: true,
          },
        }),
      );
    }
  }

  /** Deleting a key that does not exist is not an error. */
  async delete(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({ Bucket: this.bucket, Key: key }),
    );
  }

  /** Readiness check: the bucket answers. */
  async ping(): Promise<void> {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  private async bucketExists(): Promise<boolean> {
    try {
      await this.ping();
      return true;
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } })
        .$metadata?.httpStatusCode;
      if (status === 404) return false;
      throw e;
    }
  }
}
