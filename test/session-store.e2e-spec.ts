import { randomUUID } from 'node:crypto';
import type { SessionRecord, SessionStore } from '@nestjs/authentication';
import { authenticationStoreContract } from '@nestjs/authentication/testing';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../src/core/prisma/prisma.service';
import { PrismaSessionStore } from '../src/modules/auth/stores/prisma-session.store';
import { resetDatabase } from './utils/database';

/**
 * Runs @nestjs/authentication's own contract suite against PrismaSessionStore on the real test database.
 *
 * The suite invents user ids ("user-<uuid>") that do not exist, while our sessions table only accepts
 * real users (foreign key). This thin adapter creates a user for each invented id and translates ids,
 * so the production schema keeps its constraint.
 */
class RealUsersAdapter implements SessionStore {
  private readonly toReal = new Map<string, string>();
  private readonly toFake = new Map<string, string>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: PrismaSessionStore,
  ) {}

  private async real(fakeId: string): Promise<string> {
    let id = this.toReal.get(fakeId);
    if (!id) {
      id = randomUUID();
      this.toReal.set(fakeId, id);
      this.toFake.set(id, fakeId);
      const tag = id.replaceAll('-', '').slice(0, 20);
      await this.prisma.user.create({
        data: {
          id,
          email: `${tag}@contract.test`,
          username: `c_${tag}`,
          passwordHash: 'x',
        },
      });
    }
    return id;
  }

  private fake(record: SessionRecord): SessionRecord {
    return {
      ...record,
      userId: this.toFake.get(record.userId) ?? record.userId,
    };
  }

  async getSession(id: string) {
    const record = await this.store.getSession(id);
    return record && this.fake(record);
  }
  async createSession(record: SessionRecord) {
    await this.store.createSession({
      ...record,
      userId: await this.real(record.userId),
    });
  }
  touchSession(id: string, at: Date) {
    return this.store.touchSession(id, at);
  }
  deleteSession(id: string) {
    return this.store.deleteSession(id);
  }
  async listUserSessions(userId: string) {
    const records = await this.store.listUserSessions(await this.real(userId));
    return records.map((r) => this.fake(r));
  }
  async deleteUserSessions(userId: string) {
    await this.store.deleteUserSessions(await this.real(userId));
  }
}

describe('PrismaSessionStore contract (e2e)', () => {
  const config = {
    get: () => process.env.DATABASE_URL,
  } as unknown as ConfigService;
  const prisma = new PrismaService(config as never);

  beforeAll(() => resetDatabase(prisma));
  afterAll(async () => {
    await resetDatabase(prisma);
    await prisma.$disconnect();
  });

  const cases = authenticationStoreContract(
    () => ({
      sessions: new RealUsersAdapter(prisma, new PrismaSessionStore(prisma)),
    }),
    { contracts: ['sessions'] },
  );

  it.each(cases.map((c) => [c.name, c] as const))('%s', async (_name, c) => {
    await c.run();
  });
});
