-- CreateEnum
CREATE TYPE "room_role" AS ENUM ('ADMIN', 'MEMBER');

-- AlterTable
ALTER TABLE "conversation_members" ADD COLUMN     "role" "room_role" NOT NULL DEFAULT 'MEMBER';

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "grace_until" TIMESTAMPTZ(3),
ADD COLUMN     "owner_id" UUID,
ADD COLUMN     "paid_by_id" UUID,
ADD COLUMN     "paid_until" TIMESTAMPTZ(3),
ADD COLUMN     "pending_owner_id" UUID,
ADD COLUMN     "support_request_id" UUID,
ADD COLUMN     "supporter_id" UUID,
ADD COLUMN     "title" VARCHAR(64);

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "primary_room_id" UUID,
ADD COLUMN     "pro_until" TIMESTAMPTZ(3);

-- CreateTable
CREATE TABLE "room_invites" (
    "id" UUID NOT NULL,
    "room_id" UUID NOT NULL,
    "invitee_id" UUID NOT NULL,
    "inviter_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "room_invites_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "room_invites_invitee_id_idx" ON "room_invites"("invitee_id");

-- CreateIndex
CREATE UNIQUE INDEX "room_invites_room_id_invitee_id_key" ON "room_invites"("room_id", "invitee_id");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_supporter_id_key" ON "conversations"("supporter_id");

-- CreateIndex
CREATE INDEX "conversations_owner_id_idx" ON "conversations"("owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_primary_room_id_key" ON "users"("primary_room_id");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_primary_room_id_fkey" FOREIGN KEY ("primary_room_id") REFERENCES "conversations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_supporter_id_fkey" FOREIGN KEY ("supporter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_support_request_id_fkey" FOREIGN KEY ("support_request_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_paid_by_id_fkey" FOREIGN KEY ("paid_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_pending_owner_id_fkey" FOREIGN KEY ("pending_owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_room_id_fkey" FOREIGN KEY ("room_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_invitee_id_fkey" FOREIGN KEY ("invitee_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "room_invites" ADD CONSTRAINT "room_invites_inviter_id_fkey" FOREIGN KEY ("inviter_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

