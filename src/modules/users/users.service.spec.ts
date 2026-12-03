import { ConflictException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { PrismaService } from '../../core/prisma/prisma.service';
import {
  normalizeEmail,
  normalizeUsername,
  UsersService,
} from './users.service';

describe('UsersService', () => {
  const prisma = { user: { create: jest.fn(), findUnique: jest.fn() } };
  const service = new UsersService(prisma as unknown as PrismaService);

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
