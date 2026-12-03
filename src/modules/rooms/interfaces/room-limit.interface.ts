/** Why the room has its limit, in the order of §14. */
export type LimitBasis = 'paid' | 'primary' | 'supporter' | 'grace' | 'free';

export interface RoomFacts {
  /** Separate payment for this room (§4 B). */
  paidUntil: Date | null;
  /** This room is its owner's primary room (§3). */
  isOwnersPrimary: boolean;
  ownerProUntil: Date | null;
  /** The assigned supporter, if any, and whether they are still a member (§4 A, §5). */
  supporter: { proUntil: Date | null; isMember: boolean } | null;
  /** Grace started by an event, such as the supporter leaving (§6). */
  graceUntil: Date | null;
}

export interface RoomLimit {
  limit: number;
  basis: LimitBasis;
  /** When the grace period ends, while in one. */
  graceUntil: Date | null;
}
