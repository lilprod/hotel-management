-- FIX-8a (security & personal data): additive only.

-- AlterTable: employee salary encrypted at rest with the dedicated data key (doc 05 §5).
-- `salary_amount` is kept (legacy, cleared by the re-encryption job once `salary_enc` is set).
ALTER TABLE "employees" ADD COLUMN "salary_enc" TEXT;

-- AlterTable: antivirus result (doc 05 §6). No new table: `files` already carries tenant_id + RLS + FORCE.
ALTER TABLE "files" ADD COLUMN "scanned_at" TIMESTAMPTZ(6),
ADD COLUMN "scan_detail" TEXT;

-- Police register: the legal snapshot is still never rewritten, except the re-encryption of the
-- document number under a new data key (key rotation, doc 05 §5). Allowed only inside a
-- transaction that sets `hm.reencrypt = on`, and only when nothing but `idDocNumberEnc` changes.
CREATE OR REPLACE FUNCTION hm_police_record_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  allowed text[] := ARRAY['signature_file_id', 'updated_at'];
  old_row jsonb;
  new_row jsonb;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on %.% is forbidden: the police register is immutable', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'HM001';
  END IF;
  IF current_setting('hm.guest_merge', true) = 'on' THEN
    allowed := allowed || ARRAY['guest_id'];
  END IF;
  old_row := to_jsonb(OLD) - allowed;
  new_row := to_jsonb(NEW) - allowed;
  IF current_setting('hm.reencrypt', true) = 'on'
     AND (NEW.snapshot - 'idDocNumberEnc') = (OLD.snapshot - 'idDocNumberEnc') THEN
    old_row := old_row - 'snapshot';
    new_row := new_row - 'snapshot';
  END IF;
  IF new_row IS DISTINCT FROM old_row
     OR (OLD.signature_file_id IS NOT NULL AND NEW.signature_file_id IS DISTINCT FROM OLD.signature_file_id) THEN
    RAISE EXCEPTION 'UPDATE on %.% may only add the signature', TG_TABLE_SCHEMA, TG_TABLE_NAME
      USING ERRCODE = 'HM001';
  END IF;
  RETURN NEW;
END
$fn$;
