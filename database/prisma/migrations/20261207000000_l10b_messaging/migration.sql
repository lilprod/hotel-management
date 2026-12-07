-- AlterEnum
ALTER TYPE "conversation_type" ADD VALUE 'GROUP';

-- AlterTable
ALTER TABLE "conversation_members" ADD COLUMN     "auto" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "conversations" ADD COLUMN     "last_message_at" TIMESTAMPTZ(6),
ADD COLUMN     "unique_key" TEXT;

-- AlterTable
ALTER TABLE "messages" ADD COLUMN     "deleted_at" TIMESTAMPTZ(6),
ADD COLUMN     "deleted_by" UUID,
ADD COLUMN     "edited_at" TIMESTAMPTZ(6),
ADD COLUMN     "mention_ids" UUID[] DEFAULT ARRAY[]::UUID[];

-- CreateIndex
CREATE INDEX "conversations_tenant_id_last_message_at_idx" ON "conversations"("tenant_id", "last_message_at");

-- CreateIndex
CREATE UNIQUE INDEX "conversations_tenant_id_unique_key_key" ON "conversations"("tenant_id", "unique_key");

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "messages"("conversation_id", "created_at");


-- ─────────────────────────── L10b business rules (not modelled by Prisma) ───────────────────────────

-- No new table: conversations, members, messages, files, notifications and preferences already carry
-- tenant_id + RLS + FORCE (migration 20261112000200). Messages are deleted logically only.
REVOKE DELETE ON "messages" FROM hm_app;

ALTER TABLE "messages" ADD CONSTRAINT "messages_body_length_check" CHECK (char_length(body) <= 4000);
-- A direct conversation and a department conversation are identified by their unique key.
ALTER TABLE "conversations" ADD CONSTRAINT "conversations_unique_key_check"
  CHECK (type::text = 'GROUP' OR unique_key IS NOT NULL);
