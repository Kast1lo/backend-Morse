-- CreateEnum
CREATE TYPE "material_kind" AS ENUM ('FILE', 'LINK');

-- CreateEnum
CREATE TYPE "material_status" AS ENUM ('UPLOADING', 'PROCESSING', 'READY');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "storage_used" BIGINT NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "materials" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "kind" "material_kind" NOT NULL,
    "status" "material_status" NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "file_name" VARCHAR(255),
    "size" BIGINT,
    "is_image" BOOLEAN NOT NULL DEFAULT false,
    "width" INTEGER,
    "height" INTEGER,
    "url" VARCHAR(2048),
    "title" VARCHAR(300),
    "description" VARCHAR(1000),
    "site_name" VARCHAR(100),
    "has_preview" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "materials_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "materials_conversation_id_created_at_idx" ON "materials"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "materials_author_id_idx" ON "materials"("author_id");

-- CreateIndex
CREATE INDEX "materials_status_created_at_idx" ON "materials"("status", "created_at");

-- AddForeignKey
ALTER TABLE "materials" ADD CONSTRAINT "materials_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "materials" ADD CONSTRAINT "materials_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Integrity the schema language cannot express.
ALTER TABLE "users" ADD CONSTRAINT "users_storage_used_check" CHECK ("storage_used" >= 0);
ALTER TABLE "materials" ADD CONSTRAINT "materials_file_check"
  CHECK ("kind" <> 'FILE' OR ("file_name" IS NOT NULL AND "size" IS NOT NULL AND "size" > 0));
ALTER TABLE "materials" ADD CONSTRAINT "materials_link_check"
  CHECK ("kind" <> 'LINK' OR "url" IS NOT NULL);
