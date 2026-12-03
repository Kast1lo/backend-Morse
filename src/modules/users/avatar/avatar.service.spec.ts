import { ConflictException } from '@nestjs/common';
import sharp from 'sharp';
import type { PrismaService } from '../../../core/prisma/prisma.service';
import type { StorageService } from '../../../core/storage/storage.service';
import { UnsupportedImageError } from './avatar-image';
import {
  AVATAR_ID_PATTERN,
  avatarKey,
  AvatarService,
  avatarUrl,
} from './avatar.service';

describe('AvatarService', () => {
  const prisma = {
    user: { findUnique: jest.fn(), updateMany: jest.fn() },
  };
  const storage = { put: jest.fn(), get: jest.fn(), delete: jest.fn() };
  const service = new AvatarService(
    prisma as unknown as PrismaService,
    storage as unknown as StorageService,
  );
  let png: Buffer;

  beforeAll(async () => {
    png = await sharp({
      create: { width: 64, height: 64, channels: 3, background: '#0f0' },
    })
      .png()
      .toBuffer();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    prisma.user.updateMany.mockResolvedValue({ count: 1 });
  });

  it('stores a WebP under a fresh random id, then deletes the old file', async () => {
    prisma.user.findUnique.mockResolvedValue({
      avatarId: 'OldOldOldOldOldOldOld0',
    });
    await service.set('u1', png);

    const [key, body, type] = storage.put.mock.calls[0];
    expect(type).toBe('image/webp');
    expect((await sharp(body as Buffer).metadata()).format).toBe('webp');
    const newId = (
      prisma.user.updateMany.mock.calls[0][0] as { data: { avatarId: string } }
    ).data.avatarId;
    expect(newId).toMatch(AVATAR_ID_PATTERN);
    expect(key).toBe(avatarKey(newId));
    expect(storage.delete).toHaveBeenCalledWith(
      avatarKey('OldOldOldOldOldOldOld0'),
    );
  });

  it('every upload gets a different id', async () => {
    prisma.user.findUnique.mockResolvedValue({ avatarId: null });
    await service.set('u1', png);
    await service.set('u1', png);
    const ids = prisma.user.updateMany.mock.calls.map(
      (c) => (c[0] as { data: { avatarId: string } }).data.avatarId,
    );
    expect(new Set(ids).size).toBe(2);
  });

  it('a bad image never reaches storage', async () => {
    await expect(service.set('u1', Buffer.from('nope'))).rejects.toBeInstanceOf(
      UnsupportedImageError,
    );
    expect(storage.put).not.toHaveBeenCalled();
    expect(prisma.user.updateMany).not.toHaveBeenCalled();
  });

  it('a concurrent change: 409, the new file is removed, the current one kept', async () => {
    prisma.user.findUnique.mockResolvedValue({
      avatarId: 'CurCurCurCurCurCurCur0',
    });
    prisma.user.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.set('u1', png)).rejects.toBeInstanceOf(
      ConflictException,
    );
    const [storedKey] = storage.put.mock.calls[0];
    expect(storage.delete).toHaveBeenCalledTimes(1);
    expect(storage.delete).toHaveBeenCalledWith(storedKey);
  });

  it('the swap only applies if the avatar is still the one we read', async () => {
    prisma.user.findUnique.mockResolvedValue({
      avatarId: 'CurCurCurCurCurCurCur0',
    });
    await service.remove('u1');
    expect(prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: 'u1', avatarId: 'CurCurCurCurCurCurCur0' },
      data: { avatarId: null },
    });
    expect(storage.delete).toHaveBeenCalledWith(
      avatarKey('CurCurCurCurCurCurCur0'),
    );
  });

  it('a storage failure while deleting an old file does not fail the request', async () => {
    storage.delete.mockRejectedValue(new Error('storage down'));
    await expect(
      service.discard('AbCdEfGhIjKlMnOpQrStUv'),
    ).resolves.toBeUndefined();
  });

  describe('serving', () => {
    it('only avatars in use are served', async () => {
      prisma.user.findUnique.mockResolvedValue(null);
      await expect(service.open('AbCdEfGhIjKlMnOpQrStUv')).resolves.toBeNull();
      expect(storage.get).not.toHaveBeenCalled();
    });

    it.each([
      '../../etc/passwd',
      'short',
      'AbCdEfGhIjKlMnOpQrSt/v',
      '%2e%2e%2fsecret00000',
    ])('malformed id %s never reaches the database or storage', async (id) => {
      await expect(service.open(id)).resolves.toBeNull();
      expect(prisma.user.findUnique).not.toHaveBeenCalled();
      expect(storage.get).not.toHaveBeenCalled();
    });
  });

  it('builds URLs and keys', () => {
    expect(avatarUrl(null)).toBeNull();
    expect(avatarUrl('abc')).toBe('/api/avatars/abc');
    expect(avatarKey('abc')).toBe('avatars/abc.webp');
  });
});
