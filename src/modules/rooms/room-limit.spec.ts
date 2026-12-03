import { FREE_LIMIT, GRACE_MS, PRO_LIMIT, roomLimit } from './room-limit';
import type { RoomFacts } from './interfaces/room-limit.interface';

const now = new Date('2026-12-03T12:00:00Z');
const DAY = 24 * 60 * 60 * 1000;
const days = (n: number) => new Date(now.getTime() + n * DAY);

const none: RoomFacts = {
  paidUntil: null,
  isOwnersPrimary: false,
  ownerProUntil: null,
  supporter: null,
  graceUntil: null,
};

describe('roomLimit (docs/rooms-spec.md)', () => {
  it('a room with no Pro basis has the Free limit of 6', () => {
    expect(roomLimit(none, now)).toEqual({
      limit: FREE_LIMIT,
      basis: 'free',
      graceUntil: null,
    });
  });

  describe('§13 examples', () => {
    it('1. A with Pro creates a first room: 11', () => {
      expect(
        roomLimit(
          { ...none, isOwnersPrimary: true, ownerProUntil: days(30) },
          now,
        ),
      ).toMatchObject({ limit: PRO_LIMIT, basis: 'primary' });
    });

    it('2. A second room without support or payment: 6', () => {
      expect(
        roomLimit({ ...none, ownerProUntil: days(30) }, now),
      ).toMatchObject({
        limit: FREE_LIMIT,
        basis: 'free',
      });
    });

    it('3. B with Pro joins and supports it: 11', () => {
      expect(
        roomLimit(
          { ...none, supporter: { proUntil: days(30), isMember: true } },
          now,
        ),
      ).toMatchObject({ limit: PRO_LIMIT, basis: 'supporter' });
    });

    it('4. B leaves: a 7-day grace period starts (recorded as graceUntil)', () => {
      expect(roomLimit({ ...none, graceUntil: days(7) }, now)).toEqual({
        limit: PRO_LIMIT,
        basis: 'grace',
        graceUntil: days(7),
      });
    });

    it('5. C with Pro supports it: 11 without grace', () => {
      expect(
        roomLimit(
          {
            ...none,
            graceUntil: days(5),
            supporter: { proUntil: days(30), isMember: true },
          },
          now,
        ),
      ).toMatchObject({ basis: 'supporter', graceUntil: null });
    });

    it('6. A leaves their primary room: still 11 while their Pro is active (membership is irrelevant)', () => {
      expect(
        roomLimit(
          { ...none, isOwnersPrimary: true, ownerProUntil: days(1) },
          now,
        ),
      ).toMatchObject({ limit: PRO_LIMIT, basis: 'primary' });
    });

    it('7. A cancels Pro: after the paid period, 7 days of grace, then Free', () => {
      const facts = { ...none, isOwnersPrimary: true, ownerProUntil: days(-3) };
      expect(roomLimit(facts, now)).toEqual({
        limit: PRO_LIMIT,
        basis: 'grace',
        graceUntil: new Date(days(-3).getTime() + GRACE_MS),
      });
      expect(roomLimit(facts, days(5))).toMatchObject({
        limit: FREE_LIMIT,
        basis: 'free',
      });
    });

    it('8. A pays for an extra room: 11 with no Pro member at all', () => {
      expect(roomLimit({ ...none, paidUntil: days(30) }, now)).toMatchObject({
        limit: PRO_LIMIT,
        basis: 'paid',
      });
    });
  });

  describe('§6 grace', () => {
    it('ends exactly 7 days after a payment ends', () => {
      const facts = { ...none, paidUntil: now };
      expect(
        roomLimit(facts, new Date(now.getTime() + GRACE_MS - 1)).basis,
      ).toBe('grace');
      expect(roomLimit(facts, new Date(now.getTime() + GRACE_MS)).basis).toBe(
        'free',
      );
    });

    it("starts when the supporter's Pro ends", () => {
      const facts = {
        ...none,
        supporter: { proUntil: days(-1), isMember: true },
      };
      expect(roomLimit(facts, now)).toMatchObject({
        basis: 'grace',
        graceUntil: days(6),
      });
    });

    it('uses the latest end when several bases ended', () => {
      const facts = {
        ...none,
        paidUntil: days(-6),
        graceUntil: days(2),
        isOwnersPrimary: true,
        ownerProUntil: days(-1),
      };
      expect(roomLimit(facts, now).graceUntil).toEqual(days(6));
    });

    it('a room that never had Pro gets no grace', () => {
      expect(roomLimit({ ...none, ownerProUntil: days(-1) }, now).basis).toBe(
        'free',
      );
    });
  });

  describe('§4-§5 support rules', () => {
    it('a supporter who is no longer a member gives nothing', () => {
      expect(
        roomLimit(
          { ...none, supporter: { proUntil: days(30), isMember: false } },
          now,
        ).basis,
      ).toBe('free');
    });

    it('a supporter without active Pro gives nothing once grace is over', () => {
      expect(
        roomLimit(
          { ...none, supporter: { proUntil: days(-8), isMember: true } },
          now,
        ).basis,
      ).toBe('free');
    });

    it("the owner's Pro counts for the primary room only", () => {
      expect(
        roomLimit(
          { ...none, isOwnersPrimary: false, ownerProUntil: days(30) },
          now,
        ).basis,
      ).toBe('free');
    });
  });

  describe('§14 priority', () => {
    it('payment first, then primary, then supporter', () => {
      const all: RoomFacts = {
        paidUntil: days(1),
        isOwnersPrimary: true,
        ownerProUntil: days(1),
        supporter: { proUntil: days(1), isMember: true },
        graceUntil: days(1),
      };
      expect(roomLimit(all, now).basis).toBe('paid');
      expect(roomLimit({ ...all, paidUntil: null }, now).basis).toBe('primary');
      expect(
        roomLimit({ ...all, paidUntil: null, isOwnersPrimary: false }, now)
          .basis,
      ).toBe('supporter');
    });
  });

  it('never more than 11', () => {
    const all: RoomFacts = {
      paidUntil: days(1),
      isOwnersPrimary: true,
      ownerProUntil: days(1),
      supporter: { proUntil: days(1), isMember: true },
      graceUntil: days(1),
    };
    expect(roomLimit(all, now).limit).toBe(11);
  });
});
