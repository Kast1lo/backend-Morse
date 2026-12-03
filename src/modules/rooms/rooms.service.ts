import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '../../generated/prisma/client';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { PrismaService } from '../../core/prisma/prisma.service';
import { ConversationEvents } from '../conversations/conversation-events';
import { directKey } from '../conversations/conversations.service';
import { MaterialsService } from '../materials/materials.service';
import {
  normalizeUsername,
  PROFILE_FIELDS,
  toPublicProfile,
} from '../users/users.service';
import { GRACE_MS, hasProBasis, roomLimit } from './room-limit';
import type { RoomLimit } from './interfaces/room-limit.interface';
import type { InviteView, Role, RoomView } from './interfaces/room.interface';

/** Rules: docs/rooms-spec.md. Section numbers below refer to it. */

type Tx = Prisma.TransactionClient;

const ROOM_SELECT = {
  id: true,
  kind: true,
  title: true,
  createdAt: true,
  ownerId: true,
  supporterId: true,
  supportRequestId: true,
  paidUntil: true,
  graceUntil: true,
  pendingOwnerId: true,
  primaryOf: { select: { id: true } },
  owner: { select: { proUntil: true } },
  supporter: { select: { proUntil: true } },
  members: {
    select: { role: true, joinedAt: true, user: { select: PROFILE_FIELDS } },
    orderBy: { joinedAt: 'asc' },
  },
} as const satisfies Prisma.ConversationSelect;

type RoomRow = Prisma.ConversationGetPayload<{ select: typeof ROOM_SELECT }>;

const INVITE_SELECT = {
  id: true,
  createdAt: true,
  room: { select: { id: true, title: true } },
  invitee: { select: PROFILE_FIELDS },
  inviter: { select: PROFILE_FIELDS },
} as const satisfies Prisma.RoomInviteSelect;

export const ROOM_NOT_FOUND = 'Room not found';
export const ROOM_FULL = 'The room is full';
const USER_NOT_FOUND = 'User not found';

const isUniqueViolation = (e: unknown) =>
  e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';

@Injectable()
export class RoomsService {
  private readonly priceRub: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly events: ConversationEvents,
    private readonly materials: MaterialsService,
    config: ConfigService<EnvironmentVariables, true>,
  ) {
    this.priceRub = config.get('ROOM_EXTRA_PRICE_RUB', { infer: true });
  }

  // --- Rooms ---

  /** The creator becomes owner and member. Their first room becomes their primary room (§3). */
  async create(me: string, title: string): Promise<RoomView> {
    const id = await this.prisma.$transaction(async (tx) => {
      const room = await tx.conversation.create({
        data: {
          kind: 'ROOM',
          title,
          ownerId: me,
          members: { create: { userId: me } },
        },
        select: { id: true },
      });
      await this.assignPrimaryIfFree(tx, me);
      return room.id;
    });
    return this.view(me, id);
  }

  /** Rooms I am a member of or own. */
  async list(me: string): Promise<RoomView[]> {
    const rows = await this.prisma.conversation.findMany({
      where: {
        kind: 'ROOM',
        OR: [{ ownerId: me }, { members: { some: { userId: me } } }],
      },
      select: ROOM_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    const now = new Date();
    return rows.map((row) => this.toView(row, me, now));
  }

  /** Visible to members and the owner; anyone else gets the same 404 as for a missing room. */
  async view(me: string, id: string): Promise<RoomView> {
    const row = await this.prisma.conversation.findFirst({
      where: {
        id,
        kind: 'ROOM',
        OR: [{ ownerId: me }, { members: { some: { userId: me } } }],
      },
      select: ROOM_SELECT,
    });
    if (!row) throw new NotFoundException(ROOM_NOT_FOUND);
    return this.toView(row, me, new Date());
  }

  /** Settings belong to the owner (§10). */
  async rename(me: string, id: string, title: string): Promise<RoomView> {
    await this.requireRole(this.prisma, me, id, ['OWNER']);
    await this.prisma.conversation.update({ where: { id }, data: { title } });
    return this.view(me, id);
  }

  /** Owner only (§9). Ends the room's payment and support; a freed primary slot moves on (§3). */
  async delete(me: string, id: string): Promise<void> {
    const materials = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, id);
      await this.requireRole(tx, me, id, ['OWNER']);
      // The library goes with the room: space back to the uploaders, files removed after.
      const ids = await this.materials.releaseConversation(tx, id);
      await tx.conversation.delete({ where: { id } });
      await this.assignPrimaryIfFree(tx, me);
      return ids;
    });
    this.events.closed$.next({ conv: id });
    await this.materials.scheduleDelete(materials);
  }

  // --- Invitations (§1, §12: limit checked on invite and on joining) ---

  async invite(
    me: string,
    roomId: string,
    username: string,
  ): Promise<InviteView> {
    const invitee = await this.findInvitable(me, username);
    const inviteId = await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      this.requireRoleIn(room, me, ['OWNER', 'ADMIN']);
      if (room.members.some((m) => m.user.id === invitee)) {
        throw new ConflictException('Already a member');
      }
      this.requireSeat(room, new Date());
      try {
        const created = await tx.roomInvite.create({
          data: { roomId, inviteeId: invitee, inviterId: me },
          select: { id: true },
        });
        return created.id;
      } catch (e) {
        if (isUniqueViolation(e))
          throw new ConflictException('Already invited');
        throw e;
      }
    });
    return this.inviteView(inviteId);
  }

  async roomInvites(me: string, roomId: string): Promise<InviteView[]> {
    await this.requireRole(this.prisma, me, roomId, ['OWNER', 'ADMIN']);
    const rows = await this.prisma.roomInvite.findMany({
      where: { roomId },
      select: INVITE_SELECT,
      orderBy: { createdAt: 'asc' },
    });
    return rows.map(toInviteView);
  }

  async cancelInvite(
    me: string,
    roomId: string,
    inviteId: string,
  ): Promise<void> {
    await this.requireRole(this.prisma, me, roomId, ['OWNER', 'ADMIN']);
    const { count } = await this.prisma.roomInvite.deleteMany({
      where: { id: inviteId, roomId },
    });
    if (count === 0) throw new NotFoundException('Invite not found');
  }

  async myInvites(me: string): Promise<InviteView[]> {
    const rows = await this.prisma.roomInvite.findMany({
      where: { inviteeId: me },
      select: INVITE_SELECT,
      orderBy: { createdAt: 'desc' },
    });
    return rows.map(toInviteView);
  }

  /** Joins atomically: the seat check and the insert happen under the room's row lock. */
  async acceptInvite(me: string, inviteId: string): Promise<RoomView> {
    const roomId = await this.prisma.$transaction(async (tx) => {
      const invite = await tx.roomInvite.findFirst({
        where: { id: inviteId, inviteeId: me },
        select: { roomId: true },
      });
      if (!invite) throw new NotFoundException('Invite not found');
      const room = await this.lockAndLoad(tx, invite.roomId);
      this.requireSeat(room, new Date());
      await tx.conversationMember.create({
        data: { conversationId: room.id, userId: me },
      });
      await tx.roomInvite.delete({ where: { id: inviteId } });
      return room.id;
    });
    return this.view(me, roomId);
  }

  async declineInvite(me: string, inviteId: string): Promise<void> {
    const { count } = await this.prisma.roomInvite.deleteMany({
      where: { id: inviteId, inviteeId: me },
    });
    if (count === 0) throw new NotFoundException('Invite not found');
  }

  /** The owner may come back to their room without an invite, if there is a seat (§2). */
  async join(me: string, roomId: string): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (room.ownerId !== me) throw new NotFoundException(ROOM_NOT_FOUND);
      if (room.members.some((m) => m.user.id === me)) {
        throw new ConflictException('Already a member');
      }
      this.requireSeat(room, new Date());
      await tx.conversationMember.create({
        data: { conversationId: roomId, userId: me },
      });
    });
    return this.view(me, roomId);
  }

  // --- Members ---

  /** Anyone may leave; the owner keeps ownership and the room keeps its Pro status (§2). */
  async leave(me: string, roomId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (!room.members.some((m) => m.user.id === me)) {
        throw new NotFoundException(ROOM_NOT_FOUND);
      }
      await this.removeMember(tx, room, me);
    });
    this.events.memberRemoved$.next({ conv: roomId, userId: me });
  }

  /** The owner removes anyone; an admin removes plain members only (§10). */
  async remove(me: string, roomId: string, userId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      const myRole = this.requireRoleIn(room, me, ['OWNER', 'ADMIN']);
      const target = room.members.find((m) => m.user.id === userId);
      if (!target) throw new NotFoundException('Member not found');
      if (userId === me)
        throw new ConflictException('Use leave to leave the room');
      if (myRole === 'ADMIN' && roleOf(room, userId) !== 'MEMBER') {
        throw new ForbiddenException('Admins can remove plain members only');
      }
      await this.removeMember(tx, room, userId);
    });
    this.events.memberRemoved$.next({ conv: roomId, userId });
  }

  async setRole(
    me: string,
    roomId: string,
    userId: string,
    role: 'ADMIN' | 'MEMBER',
  ): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      this.requireRoleIn(room, me, ['OWNER']);
      if (userId === room.ownerId) {
        throw new ConflictException("The owner's role cannot be changed");
      }
      if (!room.members.some((m) => m.user.id === userId)) {
        throw new NotFoundException('Member not found');
      }
      await tx.conversationMember.update({
        where: { conversationId_userId: { conversationId: roomId, userId } },
        data: { role },
      });
    });
    return this.view(me, roomId);
  }

  // --- Pro support (§4 A, §5) ---

  /** The owner asks a member to support the room; it applies once they accept. */
  async requestSupport(
    me: string,
    roomId: string,
    userId: string,
  ): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      this.requireRoleIn(room, me, ['OWNER']);
      this.requireSupportable(room, userId);
      await tx.conversation.update({
        where: { id: roomId },
        data: { supportRequestId: userId },
      });
    });
    return this.view(me, roomId);
  }

  /**
   * A Pro member agrees to support the room: explicit consent (§4 A). Without the owner's request
   * it is only possible while the room has no active supporter, so nobody is pushed out.
   */
  async support(me: string, roomId: string): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (!room.members.some((m) => m.user.id === me)) {
        throw new NotFoundException(ROOM_NOT_FOUND);
      }
      this.requireSupportable(room, me);
      const user = await tx.user.findUniqueOrThrow({
        where: { id: me },
        select: { proUntil: true },
      });
      const now = new Date();
      if (!user.proUntil || user.proUntil <= now) {
        throw new ForbiddenException(
          'Supporting a room needs an active Pro subscription',
        );
      }
      const current = room.supporterId;
      const currentActive =
        current !== null &&
        current !== me &&
        room.members.some((m) => m.user.id === current) &&
        room.supporter?.proUntil != null &&
        room.supporter.proUntil > now;
      if (currentActive && room.supportRequestId !== me) {
        throw new ConflictException('The room already has a supporter');
      }
      try {
        await tx.conversation.update({
          where: { id: roomId },
          data: {
            supporterId: me,
            supportRequestId:
              room.supportRequestId === me ? null : room.supportRequestId,
          },
        });
      } catch (e) {
        // supporter_id is unique: one supported room per person (§5).
        if (isUniqueViolation(e)) {
          throw new ConflictException('You already support another room');
        }
        throw e;
      }
    });
    return this.view(me, roomId);
  }

  /** The supporter stops, or the owner withdraws the support. Losing it starts grace (§6). */
  async stopSupport(me: string, roomId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      const isOwner = room.ownerId === me;
      if (room.supporterId !== me && !isOwner) {
        if (!room.members.some((m) => m.user.id === me)) {
          throw new NotFoundException(ROOM_NOT_FOUND);
        }
        throw new ForbiddenException(
          'Only the supporter or the owner can stop the support',
        );
      }
      if (!room.supporterId)
        throw new NotFoundException('The room has no supporter');
      await this.changeBasis(tx, room, { supporterId: null });
    });
  }

  // --- Ownership (§8) ---

  async offerOwnership(
    me: string,
    roomId: string,
    userId: string,
  ): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      this.requireRoleIn(room, me, ['OWNER']);
      if (userId === me)
        throw new ConflictException('You already own the room');
      if (!room.members.some((m) => m.user.id === userId)) {
        throw new NotFoundException('Member not found');
      }
      await tx.conversation.update({
        where: { id: roomId },
        data: { pendingOwnerId: userId },
      });
    });
    return this.view(me, roomId);
  }

  /** Either side can call it off: the owner withdraws, the offered member declines. */
  async cancelOwnershipOffer(me: string, roomId: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (room.ownerId !== me && room.pendingOwnerId !== me) {
        throw new NotFoundException('No ownership offer');
      }
      await tx.conversation.update({
        where: { id: roomId },
        data: { pendingOwnerId: null },
      });
    });
  }

  /**
   * The new owner confirms. The old owner's payment for the room ends and their primary slot is
   * freed; the room can become the new owner's primary room; Pro is recomputed (§8).
   */
  async acceptOwnership(me: string, roomId: string): Promise<RoomView> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (room.pendingOwnerId !== me)
        throw new NotFoundException('No ownership offer');
      if (!room.members.some((m) => m.user.id === me)) {
        throw new ConflictException('Only a member can take over the room');
      }
      const oldOwner = room.ownerId!;
      const before = this.limitOf(room, new Date());

      if (room.primaryOf?.id === oldOwner) {
        await tx.user.update({
          where: { id: oldOwner },
          data: { primaryRoomId: null },
        });
      }
      await tx.conversation.update({
        where: { id: roomId },
        data: {
          ownerId: me,
          pendingOwnerId: null,
          paidUntil: null,
          paidById: null,
          // The owner cannot be the supporter of their own room (§5).
          ...(room.supporterId === me && { supporterId: null }),
          ...(room.supportRequestId === me && { supportRequestId: null }),
          // Staff roles are the new owner's to give: they become a plain member row.
          members: {
            update: {
              where: {
                conversationId_userId: { conversationId: roomId, userId: me },
              },
              data: { role: 'MEMBER' },
            },
          },
        },
      });
      await this.assignPrimaryIfFree(tx, oldOwner);
      await this.assignPrimaryIfFree(tx, me);
      await this.startGraceIfLost(tx, roomId, before);
    });
    return this.view(me, roomId);
  }

  // --- Billing hooks (stage B8): no HTTP endpoint changes payment or Pro ---

  /** Records a payment for an extra room. Only its owner pays for it (§4 B). */
  async setRoomPaidUntil(
    roomId: string,
    payerId: string,
    until: Date | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      const room = await this.lockAndLoad(tx, roomId);
      if (room.ownerId !== payerId) {
        throw new ForbiddenException('Only the owner pays for a room');
      }
      await this.changeBasis(tx, room, {
        paidUntil: until,
        paidById: until ? payerId : null,
      });
    });
  }

  // --- Internals ---

  private toView(row: RoomRow, me: string, now: Date): RoomView {
    const limit = this.limitOf(row, now);
    const isOwner = row.ownerId === me;
    const myMember = row.members.find((m) => m.user.id === me);
    const myRole: Role = isOwner ? 'OWNER' : (myMember?.role ?? 'MEMBER');
    const staff = myRole !== 'MEMBER';
    return {
      id: row.id,
      kind: 'ROOM',
      title: row.title!,
      createdAt: row.createdAt,
      ownerId: row.ownerId!,
      myRole,
      isMember: myMember !== undefined,
      members: row.members.map((m) => ({
        ...toPublicProfile(m.user),
        role: m.user.id === row.ownerId ? 'OWNER' : m.role,
        joinedAt: m.joinedAt,
      })),
      limit: {
        max: limit.limit,
        used: row.members.length,
        basis: limit.basis,
        graceUntil: limit.graceUntil,
      },
      supporterId: row.supporterId,
      supportRequestId:
        staff || row.supportRequestId === me ? row.supportRequestId : null,
      pendingOwnerId: row.pendingOwnerId,
      ...(isOwner && {
        payment: { paidUntil: row.paidUntil, priceRub: this.priceRub },
      }),
    };
  }

  private limitOf(row: RoomRow, now: Date): RoomLimit {
    return roomLimit(
      {
        paidUntil: row.paidUntil,
        isOwnersPrimary:
          row.primaryOf !== null && row.primaryOf.id === row.ownerId,
        ownerProUntil: row.owner?.proUntil ?? null,
        supporter: row.supporterId
          ? {
              proUntil: row.supporter?.proUntil ?? null,
              isMember: row.members.some((m) => m.user.id === row.supporterId),
            }
          : null,
        graceUntil: row.graceUntil,
      },
      now,
    );
  }

  /** Row lock on the room: concurrent joins, invites and Pro changes of one room run one by one. */
  private async lock(tx: Tx, roomId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM conversations WHERE id = ${roomId}::uuid AND kind = 'ROOM' FOR UPDATE`;
    if (rows.length === 0) throw new NotFoundException(ROOM_NOT_FOUND);
  }

  private async lockAndLoad(tx: Tx, roomId: string): Promise<RoomRow> {
    await this.lock(tx, roomId);
    return tx.conversation.findUniqueOrThrow({
      where: { id: roomId },
      select: ROOM_SELECT,
    });
  }

  private async requireRole(
    db: Tx | PrismaService,
    me: string,
    roomId: string,
    allowed: Role[],
  ): Promise<Role> {
    const room = await db.conversation.findFirst({
      where: { id: roomId, kind: 'ROOM' },
      select: ROOM_SELECT,
    });
    if (!room) throw new NotFoundException(ROOM_NOT_FOUND);
    return this.requireRoleIn(room, me, allowed);
  }

  /** Outsiders get a 404 (the room's existence is not confirmed); members without the role a 403. */
  private requireRoleIn(room: RoomRow, me: string, allowed: Role[]): Role {
    const role = roleOf(room, me);
    if (!role) throw new NotFoundException(ROOM_NOT_FOUND);
    if (!allowed.includes(role)) {
      throw new ForbiddenException(
        'You do not have the rights for this in the room',
      );
    }
    return role;
  }

  private requireSeat(room: RoomRow, now: Date) {
    if (room.members.length >= this.limitOf(room, now).limit) {
      throw new ConflictException(ROOM_FULL);
    }
  }

  private requireSupportable(room: RoomRow, userId: string) {
    if (userId === room.ownerId) {
      throw new ConflictException('The owner cannot support their own room');
    }
    if (!room.members.some((m) => m.user.id === userId)) {
      throw new NotFoundException('Member not found');
    }
  }

  /** Removes a membership and everything tied to it; support ends and may start grace (§5, §6). */
  private async removeMember(tx: Tx, room: RoomRow, userId: string) {
    const before = this.limitOf(room, new Date());
    await tx.conversationMember.delete({
      where: { conversationId_userId: { conversationId: room.id, userId } },
    });
    await tx.conversation.update({
      where: { id: room.id },
      data: {
        ...(room.supporterId === userId && { supporterId: null }),
        ...(room.supportRequestId === userId && { supportRequestId: null }),
        ...(room.pendingOwnerId === userId && { pendingOwnerId: null }),
      },
    });
    await this.startGraceIfLost(tx, room.id, before);
  }

  private async changeBasis(
    tx: Tx,
    room: RoomRow,
    data: Prisma.ConversationUncheckedUpdateInput,
  ) {
    const before = this.limitOf(room, new Date());
    await tx.conversation.update({ where: { id: room.id }, data });
    await this.startGraceIfLost(tx, room.id, before);
  }

  /** §6: when an event takes away the room's last Pro basis, 7 days of grace start now. */
  private async startGraceIfLost(tx: Tx, roomId: string, before: RoomLimit) {
    if (!hasProBasis(before)) return;
    const now = new Date();
    const after = this.limitOf(
      await tx.conversation.findUniqueOrThrow({
        where: { id: roomId },
        select: ROOM_SELECT,
      }),
      now,
    );
    if (hasProBasis(after)) return;
    await tx.conversation.update({
      where: { id: roomId },
      data: { graceUntil: new Date(now.getTime() + GRACE_MS) },
    });
  }

  /** §3: a user who owns rooms has a primary one: their oldest, when the slot is free. */
  private async assignPrimaryIfFree(tx: Tx, userId: string) {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { primaryRoomId: true },
    });
    if (!user || user.primaryRoomId) return;
    const oldest = await tx.conversation.findFirst({
      where: { ownerId: userId, kind: 'ROOM' },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    });
    if (oldest) {
      await tx.user.update({
        where: { id: userId },
        data: { primaryRoomId: oldest.id },
      });
    }
  }

  /**
   * Who can be invited: a visible user, or a hidden one the inviter already talks to directly.
   * Anyone else answers like a missing user, so hidden accounts cannot be confirmed.
   */
  private async findInvitable(me: string, username: string): Promise<string> {
    const user = await this.prisma.user.findUnique({
      where: { username: normalizeUsername(username) },
      select: { id: true, discoverable: true },
    });
    if (!user) throw new NotFoundException(USER_NOT_FOUND);
    if (user.discoverable || user.id === me) return user.id;
    const talks = await this.prisma.conversation.count({
      where: { directKey: directKey(me, user.id) },
    });
    if (!talks) throw new NotFoundException(USER_NOT_FOUND);
    return user.id;
  }

  private async inviteView(id: string): Promise<InviteView> {
    const row = await this.prisma.roomInvite.findUniqueOrThrow({
      where: { id },
      select: INVITE_SELECT,
    });
    return toInviteView(row);
  }
}

function roleOf(room: RoomRow, userId: string): Role | null {
  if (room.ownerId === userId) return 'OWNER';
  return room.members.find((m) => m.user.id === userId)?.role ?? null;
}

function toInviteView(
  row: Prisma.RoomInviteGetPayload<{ select: typeof INVITE_SELECT }>,
): InviteView {
  return {
    id: row.id,
    room: { id: row.room.id, title: row.room.title! },
    invitee: toPublicProfile(row.invitee),
    inviter: row.inviter ? toPublicProfile(row.inviter) : null,
    createdAt: row.createdAt,
  };
}
