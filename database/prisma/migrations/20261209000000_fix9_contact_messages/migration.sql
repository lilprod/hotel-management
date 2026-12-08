-- FIX-9 — Public contact form of the customer portal (doc 05 §Captcha): `contact_messages`, read and
-- marked handled by the reception (portal desk). Additive only.
-- Section 1 is Prisma's DDL (prisma migrate diff); sections 2+ are hand-written.

-- ─────────────────────────── 1. DDL (prisma migrate diff) ───────────────────────────
-- CreateEnum
CREATE TYPE "contact_message_status" AS ENUM ('NEW', 'HANDLED');

-- CreateTable
CREATE TABLE "contact_messages" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "guest_id" UUID,
    "name" VARCHAR(120) NOT NULL,
    "email" VARCHAR(254) NOT NULL,
    "phone" VARCHAR(32),
    "subject" VARCHAR(150) NOT NULL,
    "message" VARCHAR(2000) NOT NULL,
    "locale" VARCHAR(5) NOT NULL DEFAULT 'fr',
    "status" "contact_message_status" NOT NULL DEFAULT 'NEW',
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "contact_messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "contact_messages_tenant_id_status_created_at_idx" ON "contact_messages"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "contact_messages_property_id_idx" ON "contact_messages"("property_id");

-- CreateIndex
CREATE INDEX "contact_messages_guest_id_idx" ON "contact_messages"("guest_id");

-- AddForeignKey
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contact_messages" ADD CONSTRAINT "contact_messages_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ─────────────────────────── 2. Integrity ───────────────────────────
-- A message is never blank; HANDLED always says when.
ALTER TABLE "contact_messages" ADD CONSTRAINT contact_messages_check CHECK (
  length(btrim(name)) >= 1 AND length(btrim(subject)) >= 1 AND length(btrim(message)) >= 1
  AND (status <> 'HANDLED' OR handled_at IS NOT NULL));

-- ─────────────────────────── 3. RLS and grants ───────────────────────────
ALTER TABLE "contact_messages" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "contact_messages" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "contact_messages" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE ON "contact_messages" TO hm_app;
