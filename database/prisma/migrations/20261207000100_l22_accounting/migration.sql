-- L22a — SYSCOHADA accounting export (EX-50) and monthly closing (EX-55).
--   * ledger_accounts: treasury journal code, « to confirm with the chartered accountant » flag.
--   * account_mappings: COMPANY / SUPPLIER kinds with an auxiliary (third-party) account; one
--     tenant-level mapping per (kind, key) (partial unique index, property_id IS NULL).
--   * accounting_exports: profile, journals, totals, file hash, frozen closing — append-only.
--   * period_closings: append-only history (CLOSE / REOPEN with motive, revision, controls, frozen
--     parameters, entries hash). The tables are unused before L22a: the old unique index on
--     (property_id, period_start) is replaced by (property_id, period_start, revision).
--   * hm_period_lock_guard: no folio line, payment or invoice dated in a locked period
--     (backstop of the application check, corrections go to the next open period).
-- Section 1 is Prisma's DDL; sections 2+ are hand-written. RLS + FORCE RLS are already enabled on
-- the four tables (20261112000200_rls_security).

-- ─────────────────────────── 1. DDL (prisma migrate diff) ───────────────────────────
-- AlterEnum
ALTER TYPE "account_mapping_kind" ADD VALUE 'COMPANY';
ALTER TYPE "account_mapping_kind" ADD VALUE 'SUPPLIER';

-- DropIndex
DROP INDEX "period_closings_property_id_period_start_key";

-- AlterTable
ALTER TABLE "account_mappings" ADD COLUMN     "auxiliary" VARCHAR(20),
ADD COLUMN     "updated_by" UUID;

-- AlterTable
ALTER TABLE "accounting_exports" ADD COLUMN     "closing_id" UUID,
ADD COLUMN     "currency" CHAR(3) NOT NULL DEFAULT 'XOF',
ADD COLUMN     "entry_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "file_hash" CHAR(64),
ADD COLUMN     "file_name" TEXT,
ADD COLUMN     "journals" TEXT[],
ADD COLUMN     "line_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "profile" TEXT NOT NULL DEFAULT 'GENERIC',
ADD COLUMN     "total_credit" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "total_debit" BIGINT NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "ledger_accounts" ADD COLUMN     "description" TEXT,
ADD COLUMN     "journal_code" VARCHAR(8),
ADD COLUMN     "to_confirm" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "period_closings" ADD COLUMN     "action" VARCHAR(8) NOT NULL DEFAULT 'CLOSE',
ADD COLUMN     "checks" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "entries_hash" CHAR(64),
ADD COLUMN     "entry_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reason" TEXT,
ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "snapshot" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "total_credit" BIGINT NOT NULL DEFAULT 0,
ADD COLUMN     "total_debit" BIGINT NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "accounting_exports_closing_id_idx" ON "accounting_exports"("closing_id");

-- CreateIndex
CREATE UNIQUE INDEX "period_closings_property_id_period_start_revision_key" ON "period_closings"("property_id", "period_start", "revision");

-- AddForeignKey
ALTER TABLE "accounting_exports" ADD CONSTRAINT "accounting_exports_closing_id_fkey" FOREIGN KEY ("closing_id") REFERENCES "period_closings"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── 2. Integrity ───────────────────────────
-- One tenant-level mapping per (kind, key); a property-level mapping overrides it.
CREATE UNIQUE INDEX "account_mappings_tenant_level_key" ON "account_mappings"("tenant_id", "kind", "key")
  WHERE property_id IS NULL;

ALTER TABLE "ledger_accounts" ADD CONSTRAINT ledger_accounts_code_check
  CHECK (code ~ '^[0-9A-Za-z]{2,20}$' AND (journal_code IS NULL OR journal_code ~ '^[A-Z0-9]{1,8}$'));

ALTER TABLE "period_closings" ADD CONSTRAINT period_closings_action_check CHECK (
  action IN ('CLOSE', 'REOPEN') AND revision >= 1
  AND period_start = date_trunc('month', period_start)::date
  AND period_end = (date_trunc('month', period_start) + interval '1 month - 1 day')::date
  AND (action = 'CLOSE' OR length(btrim(coalesce(reason, ''))) >= 5)
  AND total_debit = total_credit);

ALTER TABLE "accounting_exports" ADD CONSTRAINT accounting_exports_check CHECK (
  format IN ('CSV', 'XLSX') AND period_end >= period_start AND total_debit = total_credit
  AND (status <> 'GENERATED' OR file_hash IS NOT NULL));

-- ─────────────────────────── 3. Append-only ───────────────────────────
-- Exports and closings are history: never updated nor deleted (a reopening is a new revision).
REVOKE UPDATE, DELETE ON "accounting_exports" FROM hm_app;
REVOKE UPDATE, DELETE ON "period_closings" FROM hm_app;
CREATE TRIGGER accounting_exports_append_only BEFORE UPDATE OR DELETE ON "accounting_exports" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();
CREATE TRIGGER period_closings_append_only BEFORE UPDATE OR DELETE ON "period_closings" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();

-- ─────────────────────────── 4. Period lock ───────────────────────────
-- A period is locked when the latest revision of its closing is a CLOSE.
CREATE OR REPLACE FUNCTION hm_period_locked(p_property uuid, p_day date) RETURNS boolean
  LANGUAGE sql STABLE AS $fn$
  SELECT COALESCE((
    SELECT c.action = 'CLOSE' FROM period_closings c
     WHERE c.property_id = p_property AND c.period_start <= p_day AND c.period_end >= p_day
     ORDER BY c.revision DESC LIMIT 1), false)
$fn$;

-- No financial document dated in a locked period (TG_ARGV[0] = the date column). Corrections are
-- reversals / credit notes dated in the open period. Backstop of the application check.
-- A row whose id already exists is let through: the insert is then a replay that the primary key
-- refuses, or skips under ON CONFLICT DO NOTHING (idempotent seeds), never a new document.
CREATE OR REPLACE FUNCTION hm_period_lock_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  d date := (to_jsonb(NEW) ->> TG_ARGV[0])::date;
  replay boolean;
BEGIN
  IF d IS NOT NULL AND hm_period_locked(NEW.property_id, d) THEN
    EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE id = $1)', TG_TABLE_SCHEMA, TG_TABLE_NAME)
      INTO replay USING NEW.id;
    IF replay THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'The accounting period of % is closed', d USING ERRCODE = 'HM001';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER folio_lines_period_lock BEFORE INSERT ON "folio_lines" FOR EACH ROW EXECUTE FUNCTION hm_period_lock_guard('business_date');
CREATE TRIGGER folio_payments_period_lock BEFORE INSERT ON "folio_payments" FOR EACH ROW EXECUTE FUNCTION hm_period_lock_guard('business_date');
CREATE TRIGGER invoices_period_lock BEFORE INSERT ON "invoices" FOR EACH ROW EXECUTE FUNCTION hm_period_lock_guard('issue_date');
