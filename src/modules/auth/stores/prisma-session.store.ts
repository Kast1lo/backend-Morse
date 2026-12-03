import { Injectable } from '@nestjs/common';
import type {
  MfaState,
  SessionRecord,
  SessionStore,
} from '@nestjs/authentication';
import { Prisma } from '../../../generated/prisma/client';
import type { Session } from '../../../generated/prisma/client';
import { PrismaService } from '../../../core/prisma/prisma.service';

/**
 * Sessions for @nestjs/authentication, kept in PostgreSQL.
 * Record ids are SHA-256 hashes of the cookie tokens (the module hashes them), so a leaked
 * table cannot be replayed as cookies. Verified against the package's store contract suite.
 */
@Injectable()
export class PrismaSessionStore implements SessionStore {
  constructor(private readonly prisma: PrismaService) {}

  async getSession(id: string): Promise<SessionRecord | undefined> {
    const row = await this.prisma.session.findUnique({ where: { id } });
    return row ? toRecord(row) : undefined;
  }

  async createSession(record: SessionRecord): Promise<void> {
    await this.prisma.session.create({
      data: {
        id: record.id,
        userId: record.userId,
        createdAt: record.createdAt,
        expiresAt: record.expiresAt,
        lastActiveAt: record.lastActiveAt,
        mfa: record.mfa ?? null,
        metadata:
          (record.metadata as Prisma.InputJsonValue | undefined) ??
          Prisma.DbNull,
      },
    });
  }

  async touchSession(id: string, lastActiveAt: Date): Promise<void> {
    // One conditional UPDATE: only moves forward (requests may finish out of order),
    // and touching a session that was revoked meanwhile is a no-op, not an error.
    await this.prisma.session.updateMany({
      where: { id, lastActiveAt: { lt: lastActiveAt } },
      data: { lastActiveAt },
    });
  }

  async deleteSession(id: string): Promise<boolean> {
    const { count } = await this.prisma.session.deleteMany({ where: { id } });
    return count > 0;
  }

  async listUserSessions(userId: string): Promise<SessionRecord[]> {
    const rows = await this.prisma.session.findMany({
      where: { userId },
      orderBy: { lastActiveAt: 'desc' },
    });
    return rows.map(toRecord);
  }

  async deleteUserSessions(userId: string): Promise<void> {
    await this.prisma.session.deleteMany({ where: { userId } });
  }
}

function toRecord(row: Session): SessionRecord {
  return {
    id: row.id,
    userId: row.userId,
    createdAt: row.createdAt,
    expiresAt: row.expiresAt,
    lastActiveAt: row.lastActiveAt,
    ...(row.mfa && { mfa: row.mfa as MfaState }),
    ...(row.metadata !== null && {
      metadata: row.metadata as Record<string, unknown>,
    }),
  };
}
