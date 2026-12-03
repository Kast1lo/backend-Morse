import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import { MaterialsService } from '../materials/materials.service';
import { AvatarService, avatarUrl } from './avatar/avatar.service';
import { GRACE_MS } from '../rooms/room-limit';
import type {
  OwnProfile,
  PrivacySettings,
  PublicProfile,
  PublicUser,
} from './interfaces/user.interface';
import type { ProfileRow } from './interfaces/user.interface';
import { PROFILE_FIELDS, toPublicProfile } from './public-profile';

export { PROFILE_FIELDS, toPublicProfile } from './public-profile';

/** The signed-in user as the auth layer sees it. Never the password hash. */
const PUBLIC_FIELDS = {
  id: true,
  email: true,
  username: true,
  createdAt: true,
} as const;

/** What other users may see. No email, no dates, no settings. */
/** What users see about themselves. */
const OWN_FIELDS = {
  ...PROFILE_FIELDS,
  email: true,
  createdAt: true,
  discoverable: true,
  showOnlineStatus: true,
  whoCanMessage: true,
} as const;

const SEARCH_LIMIT = 20;

export class UsernameTakenException extends ConflictException {
  constructor() {
    super('Username is already taken');
  }
}

@Injectable()
export class UsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly avatars: AvatarService,
    private readonly materials: MaterialsService,
  ) {}

  async create(input: {
    email: string;
    username: string;
    passwordHash: string;
  }): Promise<PublicUser> {
    try {
      return await this.prisma.user.create({
        data: {
          email: normalizeEmail(input.email),
          username: normalizeUsername(input.username),
          passwordHash: input.passwordHash,
        },
        select: PUBLIC_FIELDS,
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        // Deliberately does not say which of the two is taken: emails are private.
        throw new ConflictException('Email or username is already taken');
      }
      throw e;
    }
  }

  findById(id: string): Promise<PublicUser | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: PUBLIC_FIELDS,
    });
  }

  /** For sign-in only: the one place the password hash is read by email. */
  async findCredentials(
    email: string,
  ): Promise<{ user: PublicUser; passwordHash: string } | null> {
    const row = await this.prisma.user.findUnique({
      where: { email: normalizeEmail(email) },
      select: { ...PUBLIC_FIELDS, passwordHash: true },
    });
    if (!row) return null;
    const { passwordHash, ...user } = row;
    return { user, passwordHash };
  }

  async getPasswordHash(id: string): Promise<string | null> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { passwordHash: true },
    });
    return row?.passwordHash ?? null;
  }

  async setPasswordHash(id: string, passwordHash: string): Promise<void> {
    await this.prisma.user.update({ where: { id }, data: { passwordHash } });
  }

  /**
   * Deletes the user with their direct conversations; sessions and memberships go with them
   * (foreign key cascade), then the avatar file.
   */
  async delete(id: string): Promise<void> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { avatarId: true },
    });
    const now = new Date();
    const materials = await this.prisma.$transaction(async (tx) => {
      // Their files everywhere, and everything in their direct conversations, go with them.
      const ids = await this.materials.releaseForUser(tx, id);
      // A direct conversation means nothing without both people in it.
      await tx.conversation.deleteMany({
        where: { kind: 'DIRECT', members: { some: { userId: id } } },
      });
      // Rooms they supported lose that support: 7 days of grace (docs/rooms-spec.md §6).
      await tx.conversation.updateMany({
        where: { supporterId: id, supporter: { proUntil: { gt: now } } },
        data: { graceUntil: new Date(now.getTime() + GRACE_MS) },
      });
      // Fails on rooms they still own (foreign key RESTRICT): see ownsRooms().
      await tx.user.deleteMany({ where: { id } });
      return ids;
    });
    await this.materials.scheduleDelete(materials);
    if (row?.avatarId) await this.avatars.discard(row.avatarId);
  }

  /** A room owner must transfer or delete their rooms before deleting the account (§9). */
  async ownsRooms(id: string): Promise<boolean> {
    return (
      (await this.prisma.conversation.count({ where: { ownerId: id } })) > 0
    );
  }

  async getOwnProfile(id: string): Promise<OwnProfile | null> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: OWN_FIELDS,
    });
    return row && toOwnProfile(row);
  }

  async updateProfile(
    id: string,
    changes: {
      username?: string;
      displayName?: string | null;
      bio?: string | null;
    },
  ): Promise<OwnProfile> {
    try {
      const row = await this.prisma.user.update({
        where: { id },
        data: {
          ...(changes.username !== undefined && {
            username: normalizeUsername(changes.username),
          }),
          ...(changes.displayName !== undefined && {
            displayName: changes.displayName,
          }),
          ...(changes.bio !== undefined && { bio: changes.bio }),
        },
        select: OWN_FIELDS,
      });
      return toOwnProfile(row);
    } catch (e) {
      // Usernames are public anyway, so saying this one is taken leaks nothing.
      if (isUniqueViolation(e)) throw new UsernameTakenException();
      throw e;
    }
  }

  async updatePrivacy(
    id: string,
    changes: Partial<PrivacySettings>,
  ): Promise<OwnProfile> {
    const row = await this.prisma.user.update({
      where: { id },
      data: {
        ...(changes.discoverable !== undefined && {
          discoverable: changes.discoverable,
        }),
        ...(changes.showOnlineStatus !== undefined && {
          showOnlineStatus: changes.showOnlineStatus,
        }),
        ...(changes.whoCanMessage !== undefined && {
          whoCanMessage: changes.whoCanMessage,
        }),
      },
      select: OWN_FIELDS,
    });
    return toOwnProfile(row);
  }

  /**
   * Someone's public profile. A user who opted out of discovery is not found by others,
   * with the same answer as a username that does not exist. Users always find themselves.
   */
  async findProfileByUsername(
    username: string,
    viewerId: string,
  ): Promise<PublicProfile | null> {
    const row = await this.prisma.user.findFirst({
      where: {
        username: normalizeUsername(username),
        OR: [{ discoverable: true }, { id: viewerId }],
      },
      select: PROFILE_FIELDS,
    });
    return row && toPublicProfile(row);
  }

  /** Discoverable users whose username starts with `prefix`, alphabetically, at most 20. */
  async search(prefix: string): Promise<PublicProfile[]> {
    const rows = await this.prisma.user.findMany({
      where: {
        discoverable: true,
        // Prisma does not escape LIKE wildcards: without this, "a_b" would also match "axb".
        username: { startsWith: escapeLike(normalizeUsername(prefix)) },
      },
      select: PROFILE_FIELDS,
      orderBy: { username: 'asc' },
      take: SEARCH_LIMIT,
    });
    return rows.map(toPublicProfile);
  }
}

export const normalizeEmail = (email: string) => email.trim().toLowerCase();
export const normalizeUsername = (username: string) =>
  username.trim().toLowerCase();

/** Escapes LIKE wildcards (`%`, `_`) and the escape character itself. */
export const escapeLike = (text: string) =>
  text.replace(/[\\%_]/g, (c) => `\\${c}`);

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

/** The stored avatar id never leaves the service: clients get a URL. */
function toOwnProfile(
  row: ProfileRow & {
    email: string;
    createdAt: Date;
    discoverable: boolean;
    showOnlineStatus: boolean;
    whoCanMessage: 'EVERYONE' | 'NOBODY';
  },
): OwnProfile {
  const {
    discoverable,
    showOnlineStatus,
    whoCanMessage,
    avatarId,
    ...profile
  } = row;
  return {
    ...profile,
    avatarUrl: avatarUrl(avatarId),
    privacy: { discoverable, showOnlineStatus, whoCanMessage },
  };
}
