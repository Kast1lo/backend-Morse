import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../../core/prisma/prisma.service';
import {
  normalizeUsername,
  PROFILE_FIELDS,
  toPublicProfile,
} from '../users/users.service';
import type { ConversationView } from './interfaces/conversation.interface';

const VIEW_SELECT = {
  id: true,
  kind: true,
  title: true,
  createdAt: true,
  members: {
    select: { user: { select: PROFILE_FIELDS } },
    orderBy: { joinedAt: 'asc' },
  },
} as const satisfies Prisma.ConversationSelect;

type ViewRow = Prisma.ConversationGetPayload<{ select: typeof VIEW_SELECT }>;

export const NOT_ACCEPTING = 'This user does not accept new conversations';

/** Same text for "no such user" and "hidden user": a hidden account must not be confirmable. */
const USER_NOT_FOUND = 'User not found';

/** One key per pair, whichever of the two starts the conversation. */
export const directKey = (a: string, b: string) =>
  a < b ? `${a}:${b}` : `${b}:${a}`;

@Injectable()
export class ConversationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * The direct conversation between `me` and `username`: the existing one, or a new one.
   * An existing conversation always opens, whatever the other person's settings are now;
   * a new one needs them to be visible and to accept new conversations.
   */
  async openDirect(
    me: string,
    username: string,
  ): Promise<{ conversation: ConversationView; created: boolean }> {
    const other = await this.prisma.user.findUnique({
      where: { username: normalizeUsername(username) },
      select: { id: true, discoverable: true, whoCanMessage: true },
    });
    if (other?.id === me) {
      throw new BadRequestException(
        'You cannot start a conversation with yourself',
      );
    }

    const key = other && directKey(me, other.id);
    const existing =
      key &&
      (await this.prisma.conversation.findUnique({
        where: { directKey: key },
        select: VIEW_SELECT,
      }));
    if (existing) return { conversation: toView(existing), created: false };

    if (!other || !other.discoverable) {
      throw new NotFoundException(USER_NOT_FOUND);
    }
    if (other.whoCanMessage === 'NOBODY') {
      throw new ForbiddenException(NOT_ACCEPTING);
    }

    try {
      const created = await this.prisma.conversation.create({
        data: {
          kind: 'DIRECT',
          directKey: key,
          members: { create: [{ userId: me }, { userId: other.id }] },
        },
        select: VIEW_SELECT,
      });
      return { conversation: toView(created), created: true };
    } catch (e) {
      // Both people opened it at the same moment: the other request created it.
      if (
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2002'
      ) {
        const row = await this.prisma.conversation.findUniqueOrThrow({
          where: { directKey: key! },
          select: VIEW_SELECT,
        });
        return { conversation: toView(row), created: false };
      }
      throw e;
    }
  }

  async list(me: string): Promise<ConversationView[]> {
    const rows = await this.prisma.conversation.findMany({
      where: { members: { some: { userId: me } } },
      select: VIEW_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toView);
  }

  /** A conversation `me` belongs to. Someone else's answers like a missing one. */
  async get(me: string, id: string): Promise<ConversationView> {
    const row = await this.prisma.conversation.findFirst({
      where: { id, members: { some: { userId: me } } },
      select: VIEW_SELECT,
    });
    if (!row) throw new NotFoundException('Conversation not found');
    return toView(row);
  }

  async isMember(conversationId: string, userId: string): Promise<boolean> {
    const row = await this.prisma.conversationMember.findUnique({
      where: { conversationId_userId: { conversationId, userId } },
      select: { userId: true },
    });
    return row !== null;
  }
}

function toView(row: ViewRow): ConversationView {
  return {
    id: row.id,
    kind: row.kind,
    title: row.title,
    createdAt: row.createdAt,
    members: row.members.map((m) => toPublicProfile(m.user)),
  };
}
