-- docs/rooms-spec.md §9: a room never exists without an owner; a direct conversation has none.
-- Prisma does not model CHECK constraints, so they live only here.
ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_room_owner_check"
  CHECK (("kind" = 'ROOM') = ("owner_id" IS NOT NULL));

ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_room_title_check"
  CHECK ("kind" <> 'ROOM' OR "title" IS NOT NULL);
