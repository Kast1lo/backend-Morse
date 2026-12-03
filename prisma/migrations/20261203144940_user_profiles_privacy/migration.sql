-- CreateEnum
CREATE TYPE "message_policy" AS ENUM ('EVERYONE', 'NOBODY');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "bio" VARCHAR(280),
ADD COLUMN     "discoverable" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "display_name" VARCHAR(64),
ADD COLUMN     "show_online_status" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "who_can_message" "message_policy" NOT NULL DEFAULT 'EVERYONE';

-- CreateIndex
CREATE INDEX "users_username_prefix_idx" ON "users"("username" text_pattern_ops);
