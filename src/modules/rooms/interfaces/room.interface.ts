import type { PublicProfile } from '../../users/interfaces/user.interface';
import type { LimitBasis } from './room-limit.interface';

export type Role = 'OWNER' | 'ADMIN' | 'MEMBER';

export interface RoomMemberView extends PublicProfile {
  role: Role;
  joinedAt: Date;
}

export interface RoomView {
  id: string;
  kind: 'ROOM';
  title: string;
  createdAt: Date;
  ownerId: string;
  /** The viewer's role; OWNER even when the owner is not a member. */
  myRole: Role;
  isMember: boolean;
  members: RoomMemberView[];
  limit: {
    max: number;
    used: number;
    basis: LimitBasis;
    graceUntil: Date | null;
  };
  supporterId: string | null;
  /** Who the owner asked to support the room: shown to the owner, admins and that person. */
  supportRequestId: string | null;
  pendingOwnerId: string | null;
  /** Owner only: the separate payment for this room and its monthly price. */
  payment?: { paidUntil: Date | null; priceRub: number };
}

export interface InviteView {
  id: string;
  room: { id: string; title: string };
  invitee: PublicProfile;
  inviter: PublicProfile | null;
  createdAt: Date;
}
