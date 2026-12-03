import type {
  RoomFacts,
  RoomLimit,
} from './interfaces/room-limit.interface'; /**
 * Room member limits: docs/rooms-spec.md §11 and §14. Pure: facts and the time in, limit out.
 */
export const FREE_LIMIT = 6;
export const PRO_LIMIT = 11;
export const GRACE_MS = 7 * 24 * 60 * 60 * 1000;

const active = (until: Date | null, now: Date) =>
  until !== null && until.getTime() > now.getTime();

const plusGrace = (until: Date | null) =>
  until === null ? null : new Date(until.getTime() + GRACE_MS);

export function roomLimit(facts: RoomFacts, now: Date): RoomLimit {
  const supporterPro =
    facts.supporter?.isMember === true ? facts.supporter.proUntil : null;
  const ownerPro = facts.isOwnersPrimary ? facts.ownerProUntil : null;

  if (active(facts.paidUntil, now)) {
    return { limit: PRO_LIMIT, basis: 'paid', graceUntil: null };
  }
  if (active(ownerPro, now)) {
    return { limit: PRO_LIMIT, basis: 'primary', graceUntil: null };
  }
  if (active(supporterPro, now)) {
    return { limit: PRO_LIMIT, basis: 'supporter', graceUntil: null };
  }

  // Grace: 7 days after the last basis ended. A basis that ended by date (payment, subscription)
  // starts it at that date; one ended by an event recorded its own end in graceUntil.
  const ends = [
    facts.graceUntil,
    plusGrace(facts.paidUntil),
    plusGrace(ownerPro),
    plusGrace(supporterPro),
  ].filter((d): d is Date => d !== null);
  const graceUntil = ends.length
    ? new Date(Math.max(...ends.map((d) => d.getTime())))
    : null;
  if (graceUntil && graceUntil.getTime() > now.getTime()) {
    return { limit: PRO_LIMIT, basis: 'grace', graceUntil };
  }
  return { limit: FREE_LIMIT, basis: 'free', graceUntil: null };
}

/** True while the room has a basis for Pro other than grace: losing it should start grace. */
export const hasProBasis = (limit: RoomLimit) =>
  limit.basis === 'paid' ||
  limit.basis === 'primary' ||
  limit.basis === 'supporter';
