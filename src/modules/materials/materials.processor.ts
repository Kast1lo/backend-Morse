import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Job, Queue } from 'bullmq';
import { cleanText } from '../../common/validation/safe-text';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { PrismaService } from '../../core/prisma/prisma.service';
import { StorageService } from '../../core/storage/storage.service';
import { ConversationEvents } from '../conversations/conversation-events';
import { makePreviews } from './image-preview';
import { sniffImage } from './image-sniff';
import type {
  ImagePreviews,
  MaterialJob,
} from './interfaces/material.interface';
import { decodeHtml } from './link-preview/decode-html';
import { readPageMeta } from './link-preview/page-meta';
import { safeFetch } from './link-preview/safe-fetch';
import {
  MATERIALS_QUEUE,
  MAX_PREVIEW_SOURCE_BYTES,
  objectKeys,
  previewKey,
} from './materials.constants';
import { MaterialsService } from './materials.service';
import { UploadsService } from './uploads.service';

const PAGE_MAX_BYTES = 1024 * 1024;
const PAGE_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** Background work on materials. Every job can run twice without harm (retries, two servers). */
@Processor(MATERIALS_QUEUE, { concurrency: 4 })
export class MaterialsProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(MaterialsProcessor.name);
  private readonly allowLoopback: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly materials: MaterialsService,
    private readonly uploads: UploadsService,
    private readonly events: ConversationEvents,
    @InjectQueue(MATERIALS_QUEUE) private readonly queue: Queue,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    super();
    this.allowLoopback = config.get('LINK_PREVIEW_ALLOW_LOOPBACK', {
      infer: true,
    });
  }

  /** Unfinished uploads are looked for every 15 minutes (one schedule for all servers). */
  async onApplicationBootstrap() {
    await this.queue.upsertJobScheduler(
      'expire-uploads',
      { every: 15 * 60 * 1000 },
      { name: 'expire-uploads', data: {} },
    );
  }

  async process(job: Job): Promise<void> {
    const { name, data } = job as unknown as MaterialJob;
    switch (name) {
      case 'process-file':
        return this.processFile(data.id);
      case 'fetch-link':
        return this.fetchLink(data.id);
      case 'delete-objects':
        return this.deleteObjects(data.ids);
      case 'expire-uploads':
        return this.expireUploads();
    }
  }

  /** Detects images from their bytes and makes previews; anything else is just a file. */
  async processFile(id: string): Promise<void> {
    const row = await this.prisma.material.findUnique({
      where: { id },
      select: { status: true, size: true, conversationId: true },
    });
    if (!row || row.status !== 'PROCESSING') return;

    let previews: ImagePreviews | null = null;
    const head = await this.storage.readStart(id, 64);
    const format = head ? sniffImage(head) : null;
    if (format && Number(row.size) <= MAX_PREVIEW_SOURCE_BYTES) {
      const bytes = await this.storage.readAll(id);
      previews = bytes ? await makePreviews(bytes).catch(() => null) : null;
    }
    if (previews) await this.storePreviews(id, previews);

    await this.markReady(id, row.conversationId, {
      isImage: previews !== null,
      width: previews?.width ?? null,
      height: previews?.height ?? null,
      hasPreview: previews !== null,
    });
  }

  /** Reads the link's page once, from our server, under the SSRF rules of safeFetch. */
  async fetchLink(id: string): Promise<void> {
    const row = await this.prisma.material.findUnique({
      where: { id },
      select: { status: true, url: true, conversationId: true },
    });
    if (!row || row.status !== 'PROCESSING' || !row.url) return;

    const data: {
      title: string | null;
      description: string | null;
      siteName: string | null;
      hasPreview: boolean;
    } = { title: null, description: null, siteName: null, hasPreview: false };
    try {
      const page = await safeFetch(row.url, {
        accept: ['text/html', 'application/xhtml+xml'],
        maxBytes: PAGE_MAX_BYTES,
        allowLoopback: this.allowLoopback,
      });
      const meta = readPageMeta(
        decodeHtml(page.body, page.contentType),
        page.url,
      );
      data.title = orNull(cleanText(meta.title ?? '', 300));
      data.description = orNull(cleanText(meta.description ?? '', 1000));
      data.siteName = orNull(cleanText(meta.siteName ?? '', 100));
      if (meta.image) {
        // Fetched and re-encoded by us: viewers never load the picture from the other site.
        const image = await safeFetch(meta.image, {
          accept: ['image/'],
          maxBytes: PAGE_IMAGE_MAX_BYTES,
          allowLoopback: this.allowLoopback,
        }).catch(() => null);
        const previews =
          image && sniffImage(image.body)
            ? await makePreviews(image.body).catch(() => null)
            : null;
        if (previews) {
          await this.storePreviews(id, previews);
          data.hasPreview = true;
        }
      }
    } catch (error) {
      // No preview, the link itself still works. Never log the page contents.
      this.logger.debug({ err: error }, 'Link preview not available');
    }
    await this.markReady(id, row.conversationId, data);
  }

  async deleteObjects(ids: string[]): Promise<void> {
    for (const id of ids) await this.uploads.abort(id);
    await this.storage.deleteMany(ids.flatMap(objectKeys));
  }

  async expireUploads(): Promise<void> {
    const ids = await this.materials.expireUploads();
    if (ids.length > 0) await this.deleteObjects(ids);
  }

  private async storePreviews(id: string, previews: ImagePreviews) {
    await this.storage.put(
      previewKey(id, 'thumb'),
      previews.thumb,
      'image/webp',
    );
    await this.storage.put(
      previewKey(id, 'large'),
      previews.large,
      'image/webp',
    );
  }

  /** Only a row still being processed is updated: one deleted meanwhile stays deleted. */
  private async markReady(
    id: string,
    conv: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    const updated = await this.prisma.material.updateMany({
      where: { id, status: 'PROCESSING' },
      data: { ...data, status: 'READY' },
    });
    if (updated.count === 1) {
      this.events.material$.next({ conv, id, change: 'updated' });
    } else {
      // Deleted while we worked: our previews must not outlive it.
      await this.storage.deleteMany(objectKeys(id));
    }
  }
}

const orNull = (text: string) => (text === '' ? null : text);
