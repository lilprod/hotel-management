-- L9 — CRM (OP-30, OP-32, OP-33, OP-34, EX-44, EX-45, EX-56): additive columns only.
--   * guests.blacklist_reason / blacklisted_at / blacklisted_by (reason mandatory, CHECK),
--     guests.vip, guests.merged_into_id / merged_at (duplicate merge, soft delete),
--     guests.anonymized_at (irreversible anonymization).
--   * companies.conditions / payment_terms_days (negotiated conditions, OP-34).
--   * communications.kind (MESSAGE / NOTE / CALL / SPECIAL_REQUEST).
--   * consents: immutable history (append-only; only the merge may re-point guest_id).
--   * police_records: the guard also lets the merge re-point guest_id (snapshot untouched).
--   * hm_norm_phone(): normalized phone key (+228) used by the duplicate detection.
-- Section 1 is Prisma's DDL; sections 2+ are hand-written.

-- ─────────────────────────── 1. DDL (prisma migrate diff) ───────────────────────────
-- CreateEnum
CREATE TYPE "communication_kind" AS ENUM ('MESSAGE', 'NOTE', 'CALL', 'SPECIAL_REQUEST');

-- AlterTable
ALTER TABLE "communications" ADD COLUMN     "kind" "communication_kind" NOT NULL DEFAULT 'MESSAGE';

-- AlterTable
ALTER TABLE "companies" ADD COLUMN     "conditions" TEXT,
ADD COLUMN     "payment_terms_days" INTEGER;

-- AlterTable
ALTER TABLE "guests" ADD COLUMN     "anonymized_at" TIMESTAMPTZ(6),
ADD COLUMN     "blacklist_reason" TEXT,
ADD COLUMN     "blacklisted_at" TIMESTAMPTZ(6),
ADD COLUMN     "blacklisted_by" UUID,
ADD COLUMN     "merged_at" TIMESTAMPTZ(6),
ADD COLUMN     "merged_into_id" UUID,
ADD COLUMN     "vip" BOOLEAN NOT NULL DEFAULT false;

-- DropIndex (superseded by the composite indexes below, same leading columns)
DROP INDEX "communications_tenant_id_guest_id_idx";

-- DropIndex
DROP INDEX "consents_tenant_id_guest_id_idx";

-- CreateIndex
CREATE INDEX "communications_tenant_id_guest_id_created_at_idx" ON "communications"("tenant_id", "guest_id", "created_at");

-- CreateIndex
CREATE INDEX "consents_tenant_id_guest_id_purpose_at_idx" ON "consents"("tenant_id", "guest_id", "purpose", "at");

-- CreateIndex
CREATE INDEX "guests_merged_into_id_idx" ON "guests"("merged_into_id");

-- AddForeignKey
ALTER TABLE "guests" ADD CONSTRAINT "guests_merged_into_id_fkey" FOREIGN KEY ("merged_into_id") REFERENCES "guests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── 2. Data migration ───────────────────────────
-- Existing blacklisted guests had no reason: the CHECK below needs one.
UPDATE "guests" SET blacklist_reason = 'Motif non renseigné (avant L9)', blacklisted_at = updated_at
 WHERE is_blacklisted AND blacklist_reason IS NULL;
-- Logged notes and calls keep their meaning in the new column.
UPDATE "communications" SET kind = CASE channel WHEN 'NOTE' THEN 'NOTE'::"communication_kind"
                                                ELSE 'CALL'::"communication_kind" END
 WHERE channel IN ('NOTE', 'PHONE');

-- ─────────────────────────── 3. Integrity ───────────────────────────
ALTER TABLE "guests" ADD CONSTRAINT guests_blacklist_reason_check CHECK (
  NOT is_blacklisted OR (blacklist_reason IS NOT NULL AND length(btrim(blacklist_reason)) > 0));
ALTER TABLE "guests" ADD CONSTRAINT guests_merge_check CHECK (
  merged_into_id IS NULL OR (merged_into_id <> id AND deleted_at IS NOT NULL AND merged_at IS NOT NULL));

-- Normalized phone key: Togo numbers (8 national digits, with or without 228 / 00228 / +228) are
-- compared on their 8 digits; other numbers on their international digits. NULL when unusable.
CREATE OR REPLACE FUNCTION hm_norm_phone(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $fn$
  SELECT CASE
    WHEN d = '' THEN NULL
    WHEN d ~ '^(00)?228[0-9]{8}$' THEN right(d, 8)
    WHEN d ~ '^[0-9]{8}$' THEN d
    WHEN d ~ '^00[0-9]{8,15}$' THEN substr(d, 3)
    WHEN d ~ '^[0-9]{9,15}$' THEN d
    ELSE NULL
  END
  FROM (SELECT regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g') AS d) x
$fn$;

-- Consents: append-only history. The only tolerated UPDATE re-points guest_id during a guest merge
-- (transaction flag hm.guest_merge = 'on', set by the merge service); every other column is frozen.
CREATE OR REPLACE FUNCTION hm_consent_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on %.% is forbidden: consent history is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'HM001';
  END IF;
  IF current_setting('hm.guest_merge', true) = 'on'
     AND (to_jsonb(NEW) - 'guest_id') IS NOT DISTINCT FROM (to_jsonb(OLD) - 'guest_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'UPDATE on %.% is forbidden: consent history is immutable (add a new line)', TG_TABLE_SCHEMA, TG_TABLE_NAME
    USING ERRCODE = 'HM001';
END
$fn$;
CREATE TRIGGER consents_immutable BEFORE UPDATE OR DELETE ON "consents" FOR EACH ROW
  EXECUTE FUNCTION hm_consent_guard();

-- Police register: unchanged rules (signature only) plus the merge re-pointing guest_id; the legal
-- snapshot (identity at check-in) is never touched.
CREATE OR REPLACE FUNCTION hm_police_record_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  allowed text[] := ARRAY['signature_file_id', 'updated_at'];
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on %.% is forbidden: the police register is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'HM001';
  END IF;
  IF current_setting('hm.guest_merge', true) = 'on' THEN
    allowed := allowed || ARRAY['guest_id'];
  END IF;
  IF (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed)
     OR (OLD.signature_file_id IS NOT NULL AND NEW.signature_file_id IS DISTINCT FROM OLD.signature_file_id) THEN
    RAISE EXCEPTION 'UPDATE on %.% may only add the signature', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'HM001';
  END IF;
  RETURN NEW;
END
$fn$;

-- hm_app: consents are never deleted (UPDATE stays granted for the merge, guarded by the trigger).
REVOKE DELETE ON "consents" FROM hm_app;
