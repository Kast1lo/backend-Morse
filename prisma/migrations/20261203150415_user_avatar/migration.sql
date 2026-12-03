-- AlterTable
ALTER TABLE "users" ADD COLUMN     "avatar_id" VARCHAR(32);

-- CreateIndex
CREATE UNIQUE INDEX "users_avatar_id_key" ON "users"("avatar_id");

