import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../core/prisma/prisma.service';
import type { MaterialsService } from '../materials/materials.service';
import type { AvatarService } from './avatar/avatar.service';
import {
  normalizeEmail,
  normalizeUsername,
  UsersService,
} from './users.service';

describe('UsersService', () => {
  const prisma = {
    user: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findFirst: jest.fn(),
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
    conversation: { deleteMany: jest.fn(), updateMany: jest.fn() },
    // Interactive transactions get the same mock as their client.
    $transaction: jest.fn(),
  };
  prisma.$transaction.mockImplementation(
    (fn: (tx: unknown) => Promise<unknown>): Promise<unknown> => fn(prisma),
  );
  const avatars = { discard: jest.fn() };
  const materials = {
    releaseForUser: jest.fn().mockResolvedValue(['m1']),
    scheduleDelete: jest.fn(),
  };
  const service = new UsersService(
    prisma as unknown as PrismaService,
    avatars as unknown as AvatarService,
    materials as unknown as MaterialsService,
  );

  beforeEach(() => jest.clearAllMocks());

  it('normalizes email and username', () => {
    expect(normalizeEmail('  Anton@Example.COM ')).toBe('anton@example.com');
    expect(normalizeUsername(' Anton_K ')).toBe('anton_k');
  });

  it('creates users with normalized fields', async () => {
    prisma.user.create.mockResolvedValue({ id: '1' });
    await service.create({
      email: 'A@B.io',
      username: 'Bob',
      passwordHash: 'h',
    });
    expect(prisma.user.create.mock.calls[0][0].data).toEqual({
      email: 'a@b.io',
      username: 'bob',
      passwordHash: 'h',
    });
  });

  describe('avatars', () => {
    const row = {
      id: '1',
      username: 'bob',
      displayName: null,
      bio: null,
      avatarId: 'AbCdEfGhIjKlMnOpQrStUv',
    };

    it('profiles carry an avatar URL, never the stored id', async () => {
      prisma.user.findFirst.mockResolvedValue(row);
      const profile = await service.findProfileByUsername('bob', '2');
      expect(profile).toEqual({
        id: '1',
        username: 'bob',
        displayName: null,
        bio: null,
        avatarUrl: '/api/avatars/AbCdEfGhIjKlMnOpQrStUv',
      });
      expect(profile).not.toHaveProperty('avatarId');
    });

    it('no avatar means a null URL', async () => {
      prisma.user.findMany.mockResolvedValue([{ ...row, avatarId: null }]);
      const [profile] = await service.search('bob');
      expect(profile.avatarUrl).toBeNull();
    });

    it('deleting a user also deletes their avatar file, after the row', async () => {
      const order: string[] = [];
      prisma.user.findUnique.mockResolvedValue({ avatarId: row.avatarId });
      prisma.user.deleteMany.mockImplementation(async () => {
        order.push('row');
        return { count: 1 };
      });
      avatars.discard.mockImplementation(async () => {
        order.push('file');
      });
      await service.delete('1');
      expect(avatars.discard).toHaveBeenCalledWith(row.avatarId);
      expect(order).toEqual(['row', 'file']);
    });

    it('deleting a user also deletes their direct conversations, in one transaction', async () => {
      prisma.user.findUnique.mockResolvedValue({ avatarId: null });
      prisma.user.deleteMany.mockResolvedValue({ count: 1 });
      await service.delete('1');
      expect(prisma.conversation.deleteMany).toHaveBeenCalledWith({
        where: { kind: 'DIRECT', members: { some: { userId: '1' } } },
      });
      expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    });

    it('deleting a user releases materials in the transaction, then removes their files', async () => {
      prisma.user.findUnique.mockResolvedValue({ avatarId: null });
      prisma.user.deleteMany.mockResolvedValue({ count: 1 });
      await service.delete('1');
      expect(materials.releaseForUser).toHaveBeenCalledWith(prisma, '1');
      expect(materials.scheduleDelete).toHaveBeenCalledWith(['m1']);
    });

    it('deleting a user without an avatar touches no storage', async () => {
      prisma.user.findUnique.mockResolvedValue({ avatarId: null });
      prisma.user.deleteMany.mockResolvedValue({ count: 1 });
      await service.delete('1');
      expect(avatars.discard).not.toHaveBeenCalled();
    });
  });

  describe('security', () => {
    it('never selects the password hash for public reads', async () => {
      prisma.user.create.mockResolvedValue({ id: '1' });
      prisma.user.findUnique.mockResolvedValue(null);
      await service.create({
        email: 'a@b.io',
        username: 'bob',
        passwordHash: 'h',
      });
      await service.findById('1');
      for (const call of [
        prisma.user.create.mock.calls[0][0],
        prisma.user.findUnique.mock.calls[0][0],
      ]) {
        expect(call.select).toBeDefined();
        expect(call.select.passwordHash).toBeUndefined();
      }
    });

    it('findCredentials keeps the hash apart from the public user', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: '1',
        email: 'a@b.io',
        username: 'bob',
        createdAt: new Date(),
        passwordHash: '$scrypt$h',
      });
      const found = await service.findCredentials(' A@B.io ');
      expect(prisma.user.findUnique.mock.calls[0][0].where).toEqual({
        email: 'a@b.io',
      });
      expect(found?.passwordHash).toBe('$scrypt$h');
      expect(found?.user).not.toHaveProperty('passwordHash');
    });

    it('a duplicate becomes a 409 that does not say which field clashed', async () => {
      prisma.user.create.mockRejectedValue(
        new Prisma.PrismaClientKnownRequestError(
          'Unique constraint failed on email',
          {
            code: 'P2002',
            clientVersion: 'test',
            meta: { target: ['email'] },
          },
        ),
      );
      const error = await service
        .create({ email: 'a@b.io', username: 'bob', passwordHash: 'h' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect((error as ConflictException).message).toBe(
        'Email or username is already taken',
      );
    });

    it('other database errors are not turned into a 409', async () => {
      prisma.user.create.mockRejectedValue(new Error('connection lost'));
      await expect(
        service.create({ email: 'a@b.io', username: 'bob', passwordHash: 'h' }),
      ).rejects.toThrow('connection lost');
    });
  });
});
