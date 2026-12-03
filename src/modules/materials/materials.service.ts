import { InjectQueue } from '@nestjs/bullmq';
import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { isUUID } from 'class-validator';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { PrismaService } from '../../core/prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { ConversationEvents } from '../conversations/conversation-events';
import { PROFILE_FIELDS, toPublicProfile } from '../users/public-profile';
import { cleanFileName } from './file-name';
import type {
  MaterialAccess as Access,
  MaterialJob,
  MaterialView,
  OwnMaterialView,
  StorageQuotaView,
} from './interfaces/material.interface';
import {
  MATERIALS_QUEUE,
  MAX_URL_LENGTH,
  PAGE_SIZE,
} from './materials.constants';
import { quotaBytes } from './quota';
import { uuid7 } from './uuid7';

type Tx = Prisma.TransactionClient;

const MATERIAL_SELECT = {
  id: true,
  conversationId: true,
  authorId: true,
  kind: true,
  status: true,
  createdAt: true,
  fileName: true,
  size: true,
  isImage: true,
  width: true,
  height: true,
  url: true,
  title: true,
  description: true,
  siteName: true,
  hasPreview: true,
  author: { select: PROFILE_FIELDS },
} as const;

type MaterialRow = Prisma.MaterialGetPayload<{
  select: typeof MATERIAL_SELECT;
}>;

export const QUOTA_EXCEEDED = 'Not enough storage space';

/**
 * A conversation's library: files and links its members share. Kept until deleted by the
 * author (or, in a room, by the owner or an admin) or until the conversation is deleted.
 * Storage is counted against the uploader's quota from the moment an upload starts.
 */
@Injectable()
export class MaterialsService {
  private readonly freeMb: number;
  private readonly proMb: number;
  private readonly expireMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: ConversationEvents,
    @InjectQueue(MATERIALS_QUEUE) private readonly queue: Queue,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.freeMb = config.get('STORAGE_QUOTA_FREE_MB', { infer: true });
    this.proMb = config.get('STORAGE_QUOTA_PRO_MB', { infer: true });
    this.expireMs =
      config.get('UPLOAD_EXPIRE_HOURS', { infer: true }) * 60 * 60 * 1000;
  }

  // --- Reading ---

  async list(
    me: string,
    conv: string,
    options: { before?: string; q?: string } = {},
  ): Promise<{ materials: MaterialView[]; next: string | null }> {
    const access = await this.access(me, conv);
    const where: Prisma.MaterialWhereInput = {
      conversationId: conv,
      // Unfinished uploads are only the uploader's business.
      OR: [{ status: { not: 'UPLOADING' } }, { authorId: me }],
    };
    const q = options.q?.trim();
    if (q) {
      where.AND = {
        OR: [
          { fileName: { contains: q, mode: 'insensitive' } },
          { title: { contains: q, mode: 'insensitive' } },
          { url: { contains: q, mode: 'insensitive' } },
        ],
      };
    }
    const rows = await this.prisma.material.findMany({
      where,
      select: MATERIAL_SELECT,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: PAGE_SIZE + 1,
      ...(options.before
        ? { cursor: { id: options.before }, skip: 1 }
        : undefined),
    });
    const page = rows.slice(0, PAGE_SIZE);
    return {
      materials: page.map((r) => this.toView(r, me, access)),
      next: rows.length > PAGE_SIZE ? page[page.length - 1].id : null,
    };
  }

  async view(me: string, id: string): Promise<MaterialView> {
    const row = await this.prisma.material.findUnique({
      where: { id },
      select: MATERIAL_SELECT,
    });
    if (!row) throw new NotFoundException('Material not found');
    const access = await this.access(
      me,
      row.conversationId,
      'Material not found',
    );
    if (row.status === 'UPLOADING' && row.authorId !== me) {
      throw new NotFoundException('Material not found');
    }
    return this.toView(row, me, access);
  }

  /**
   * The stored file of a material the user may see, for downloading.
   * Null for links and for files not fully uploaded.
   */
  async fileFor(
    me: string,
    id: string,
  ): Promise<{ id: string; name: string; size: number } | null> {
    const view = await this.view(me, id);
    if (!view.file || view.status === 'UPLOADING') return null;
    return { id, name: view.file.name, size: view.file.size };
  }

  async previewFor(me: string, id: string): Promise<boolean> {
    return (await this.view(me, id)).preview !== null;
  }

  async mine(me: string): Promise<OwnMaterialView[]> {
    const rows = await this.prisma.material.findMany({
      where: { authorId: me, kind: 'FILE' },
      select: {
        id: true,
        conversationId: true,
        kind: true,
        status: true,
        createdAt: true,
        fileName: true,
        size: true,
      },
      orderBy: [{ size: 'desc' }, { id: 'desc' }],
    });
    return rows.map((r) => ({
      ...r,
      name: r.fileName ?? 'file',
      size: Number(r.size ?? 0),
    }));
  }

  async quota(me: string): Promise<StorageQuotaView> {
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: me },
      select: { storageUsed: true, proUntil: true },
    });
    const { limit, plan } = quotaBytes(
      user.proUntil,
      new Date(),
      this.freeMb,
      this.proMb,
    );
    return { used: Number(user.storageUsed), limit, plan };
  }

  /** The largest quota anyone can have: an absolute cap for a single upload. */
  get maxQuotaBytes(): number {
    return Math.max(this.freeMb, this.proMb) * 1024 * 1024;
  }

  // --- Links ---

  async addLink(
    me: string,
    conv: string,
    rawUrl: string,
  ): Promise<MaterialView> {
    const access = await this.access(me, conv);
    const url = normalizeLink(rawUrl);
    const row = await this.prisma.material.create({
      data: {
        id: uuid7(),
        conversationId: conv,
        authorId: me,
        kind: 'LINK',
        status: 'PROCESSING',
        url,
      },
      select: MATERIAL_SELECT,
    });
    await this.enqueue({ name: 'fetch-link', data: { id: row.id } });
    this.events.material$.next({ conv, id: row.id, change: 'added' });
    return this.toView(row, me, access);
  }

  // --- Uploads (called by the tus hooks) ---

  /**
   * Starts an upload: checks access, reserves `size` bytes of the uploader's quota and creates
   * the material, all or nothing. Throws HttpException on refusal.
   */
  async startUpload(
    me: string,
    id: string,
    conv: string,
    rawName: string | null | undefined,
    size: number,
  ): Promise<void> {
    if (!Number.isSafeInteger(size) || size < 1) {
      throw new BadRequestException('The file size must be known and above 0');
    }
    await this.access(me, conv);
    await this.prisma.$transaction(async (tx) => {
      if (!(await this.reserve(tx, me, size))) {
        throw new HttpException(QUOTA_EXCEEDED, HttpStatus.PAYLOAD_TOO_LARGE);
      }
      await tx.material.create({
        data: {
          id,
          conversationId: conv,
          authorId: me,
          kind: 'FILE',
          status: 'UPLOADING',
          fileName: cleanFileName(rawName),
          size: BigInt(size),
        },
      });
    });
  }

  /** Only the uploader may continue, inspect or cancel an unfinished upload. */
  async canTouchUpload(me: string, id: string): Promise<boolean> {
    const row = await this.prisma.material.findUnique({
      where: { id },
      select: { authorId: true, status: true },
    });
    return row?.authorId === me && row.status === 'UPLOADING';
  }

  /** All bytes are in: check and preview it in the background, show it in the library. */
  async finishUpload(id: string): Promise<void> {
    const row = await this.prisma.material.update({
      where: { id, status: 'UPLOADING' },
      data: { status: 'PROCESSING' },
      select: { conversationId: true },
    });
    await this.enqueue({ name: 'process-file', data: { id } });
    this.events.material$.next({
      conv: row.conversationId,
      id,
      change: 'added',
    });
  }

  /** An upload cancelled by its uploader (tus DELETE): the row goes, the space comes back. */
  async cancelUpload(id: string): Promise<void> {
    await this.deleteRows({ id, status: 'UPLOADING' }, true);
  }

  /** Uploads not finished in time: dropped, space given back. Returns their ids. */
  async expireUploads(now = new Date()): Promise<string[]> {
    const { ids } = await this.deleteRows(
      {
        status: 'UPLOADING',
        createdAt: { lt: new Date(now.getTime() - this.expireMs) },
      },
      true,
    );
    return ids;
  }

  // --- Deleting ---

  async remove(me: string, id: string): Promise<void> {
    const row = await this.prisma.material.findUnique({
      where: { id },
      select: { authorId: true, conversationId: true },
    });
    if (!row) throw new NotFoundException('Material not found');
    if (row.authorId !== me) {
      // Outsiders learn nothing; members without the right are told so.
      const access = await this.access(
        me,
        row.conversationId,
        'Material not found',
      );
      if (!canModerate(access)) {
        throw new ForbiddenException('Only its author can delete it here');
      }
    }
    const { ids } = await this.deleteRows({ id });
    await this.scheduleDelete(ids);
  }

  /**
   * Before a conversation is deleted, in the same transaction: gives back its files' space to
   * their uploaders. Rows go with the conversation (cascade); objects are removed afterwards
   * with scheduleDelete(ids).
   */
  async releaseConversation(tx: Tx, conv: string): Promise<string[]> {
    const rows = await tx.material.findMany({
      where: { conversationId: conv },
      select: { id: true, authorId: true, size: true, kind: true },
    });
    await this.releaseAll(tx, rows);
    return rows.map((r) => r.id);
  }

  /**
   * Before a user is deleted, in the same transaction: their own materials (everywhere) and
   * everything in their direct conversations are going. Others' space is given back.
   */
  async releaseForUser(tx: Tx, userId: string): Promise<string[]> {
    const rows = await tx.material.findMany({
      where: {
        OR: [
          { authorId: userId },
          {
            conversation: {
              kind: 'DIRECT',
              members: { some: { userId } },
            },
          },
        ],
      },
      select: { id: true, authorId: true, size: true, kind: true },
    });
    await this.releaseAll(
      tx,
      rows.filter((r) => r.authorId !== userId),
    );
    return rows.map((r) => r.id);
  }

  /** Removes the objects of deleted materials, in the background (retried on failure). */
  async scheduleDelete(ids: string[]): Promise<void> {
    for (let i = 0; i < ids.length; i += 500) {
      await this.enqueue({
        name: 'delete-objects',
        data: { ids: ids.slice(i, i + 500) },
      });
    }
  }

  // --- Helpers ---

  /** Members, and a room's owner even when not a member. Anyone else: 404. */
  async access(
    me: string,
    conv: string,
    notFound = 'Conversation not found',
  ): Promise<Access> {
    // Ids from outside (tus metadata) may be anything: answer like a missing conversation.
    if (!isUUID(conv)) throw new NotFoundException(notFound);
    const row = await this.prisma.conversation.findUnique({
      where: { id: conv },
      select: {
        kind: true,
        ownerId: true,
        members: { where: { userId: me }, select: { role: true } },
      },
    });
    if (!row) throw new NotFoundException(notFound);
    if (row.kind === 'ROOM' && row.ownerId === me)
      return { kind: 'ROOM', role: 'OWNER' };
    const member = row.members[0];
    if (!member) throw new NotFoundException(notFound);
    return { kind: row.kind, role: member.role };
  }

  /**
   * Deletes the materials matching `where` and gives their space back. The DELETE itself decides
   * which rows go (RETURNING), so two deletes at once never give the same space back twice.
   * `onlyUploading`: skip rows whose upload finished in the meantime.
   */
  private async deleteRows(
    where: Prisma.MaterialWhereInput,
    onlyUploading = false,
  ): Promise<{ ids: string[] }> {
    const candidates = (
      await this.prisma.material.findMany({ where, select: { id: true } })
    ).map((r) => r.id);
    if (candidates.length === 0) return { ids: [] };
    const deleted = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          authorId: string;
          size: bigint | null;
          kind: string;
          conversationId: string;
        }[]
      >`
        DELETE FROM materials
        WHERE id = ANY(${candidates}::uuid[])
          AND (${onlyUploading}::boolean = false OR status = 'UPLOADING')
        RETURNING id, author_id AS "authorId", size, kind::text AS kind,
                  conversation_id AS "conversationId"`;
      await this.releaseAll(tx, rows);
      return rows;
    });
    for (const r of deleted) {
      this.events.material$.next({
        conv: r.conversationId,
        id: r.id,
        change: 'removed',
      });
    }
    return { ids: deleted.map((r) => r.id) };
  }

  /** Atomically adds `size` to the user's usage if it stays within their quota. */
  private async reserve(
    tx: Tx,
    userId: string,
    size: number,
  ): Promise<boolean> {
    const mb = 1024n * 1024n;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      UPDATE users SET storage_used = storage_used + ${BigInt(size)}::bigint
      WHERE id = ${userId}::uuid
        AND storage_used + ${BigInt(size)}::bigint <=
          CASE WHEN pro_until > now() THEN ${BigInt(this.proMb) * mb}::bigint
               ELSE ${BigInt(this.freeMb) * mb}::bigint END
      RETURNING id`;
    return rows.length === 1;
  }

  private async releaseAll(
    tx: Tx,
    rows: { authorId: string; size: bigint | null; kind: string }[],
  ): Promise<void> {
    const perAuthor = new Map<string, bigint>();
    for (const r of rows) {
      if (r.kind !== 'FILE' || !r.size) continue;
      perAuthor.set(r.authorId, (perAuthor.get(r.authorId) ?? 0n) + r.size);
    }
    for (const [authorId, bytes] of perAuthor) {
      await tx.$executeRaw`
        UPDATE users SET storage_used = GREATEST(storage_used - ${bytes}::bigint, 0)
        WHERE id = ${authorId}::uuid`;
    }
  }

  private async enqueue(job: MaterialJob): Promise<void> {
    await this.queue.add(job.name, job.data);
  }

  private toView(row: MaterialRow, me: string, access: Access): MaterialView {
    const base = `/api/materials/${row.id}`;
    return {
      id: row.id,
      conversationId: row.conversationId,
      kind: row.kind,
      status: row.status,
      createdAt: row.createdAt,
      author: toPublicProfile(row.author),
      file:
        row.kind === 'FILE'
          ? {
              name: row.fileName ?? 'file',
              size: Number(row.size ?? 0),
              isImage: row.isImage,
              width: row.width,
              height: row.height,
              url: `${base}/file`,
            }
          : null,
      link:
        row.kind === 'LINK'
          ? {
              url: row.url ?? '',
              title: row.title,
              description: row.description,
              siteName: row.siteName,
            }
          : null,
      preview: row.hasPreview
        ? { thumb: `${base}/preview/thumb`, large: `${base}/preview/large` }
        : null,
      canDelete: row.authorId === me || canModerate(access),
    };
  }
}

const canModerate = (access: Access) =>
  access.kind === 'ROOM' &&
  (access.role === 'OWNER' || access.role === 'ADMIN');

/** A link as stored and shown: http(s), no credentials, normalised, at most 2048 characters. */
export function normalizeLink(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new BadRequestException('Not a valid link');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BadRequestException('Only http and https links');
  }
  if (url.username || url.password) {
    throw new BadRequestException('Links with a password are not accepted');
  }
  const href = url.toString();
  if (href.length > MAX_URL_LENGTH)
    throw new BadRequestException('Link is too long');
  return href;
}
