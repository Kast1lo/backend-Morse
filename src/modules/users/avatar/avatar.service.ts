import { randomBytes } from 'node:crypto';
import { ConflictException, Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../../core/prisma/prisma.service';
import { StorageService } from '../../../core/storage/storage.service';
import { toAvatar } from './avatar-image';
import type { StoredObject } from '../../../core/storage/interfaces/stored-object.interface';

/** Avatar ids are random (128 bits), so a URL cannot be guessed from a username or user id. */
export const AVATAR_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export const avatarKey = (avatarId: string) => `avatars/${avatarId}.webp`;
export const avatarUrl = (avatarId: string | null) =>
  avatarId ? `/api/avatars/${avatarId}` : null;

@Injectable()
export class AvatarService {
  private readonly logger = new Logger(AvatarService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
  ) {}

  /** Re-encodes and stores the image, then makes it the user's avatar. The old one is deleted. */
  async set(userId: string, upload: Buffer): Promise<void> {
    const image = await toAvatar(upload);
    const avatarId = randomBytes(16).toString('base64url');
    await this.storage.put(avatarKey(avatarId), image, 'image/webp');
    try {
      await this.replace(userId, avatarId);
    } catch (e) {
      await this.discard(avatarId);
      throw e;
    }
  }

  async remove(userId: string): Promise<void> {
    await this.replace(userId, null);
  }

  /** Only avatars currently in use are served: replaced and deleted ones are gone. */
  async open(avatarId: string): Promise<StoredObject | null> {
    if (!AVATAR_ID_PATTERN.test(avatarId)) return null;
    const owner = await this.prisma.user.findUnique({
      where: { avatarId },
      select: { id: true },
    });
    return owner ? this.storage.get(avatarKey(avatarId)) : null;
  }

  /** Deletes a stored avatar. A failure only leaves an orphaned file behind, so it is logged, not thrown. */
  async discard(avatarId: string): Promise<void> {
    try {
      await this.storage.delete(avatarKey(avatarId));
    } catch (e) {
      this.logger.warn(
        { err: e, avatarId },
        'Could not delete an old avatar from storage',
      );
    }
  }

  /**
   * Swaps the avatar id only if nobody changed it meanwhile (two uploads at once),
   * so no stored file is ever left without an owner or deleted while still in use.
   */
  private async replace(userId: string, avatarId: string | null) {
    const current = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { avatarId: true },
    });
    const { count } = await this.prisma.user.updateMany({
      where: { id: userId, avatarId: current?.avatarId ?? null },
      data: { avatarId },
    });
    if (count === 0) {
      throw new ConflictException('The avatar was changed at the same time');
    }
    if (current?.avatarId) await this.discard(current.avatarId);
  }
}
