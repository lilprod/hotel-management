-- L9b — Loyalty (OP-31): points ledger, tiers, VIP status, points as a payment method.
-- Additive only:
--   * loyalty_programs.auto_enroll (automatic enrolment at the first earning invoice);
--   * loyalty_tiers.vip (reaching the tier sets guests.vip, leaving it clears the flag);
--   * loyalty_transactions.lot_id (credit lot a targeted debit consumes first: EXPIRE of a lot,
--     proportional REVERSAL of an EARN by a credit note) and .meta (computation details).
-- The ledger stays append-only (trigger loyalty_transactions_append_only and hm_app SELECT/INSERT
-- grants of 20261112000200_rls_security; RLS already enabled and forced on the four tables).
-- Section 1 is Prisma's DDL; sections 2+ are hand-written.

-- ─────────────────────────── 1. DDL (prisma migrate diff) ───────────────────────────
-- DropIndex (superseded by the composite indexes below, same leading columns)
DROP INDEX "loyalty_transactions_account_id_idx";

-- DropIndex
DROP INDEX "loyalty_transactions_tenant_id_idx";

-- AlterTable
ALTER TABLE "loyalty_programs" ADD COLUMN     "auto_enroll" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "loyalty_tiers" ADD COLUMN     "vip" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "loyalty_transactions" ADD COLUMN     "lot_id" UUID,
ADD COLUMN     "meta" JSONB;

-- CreateIndex
CREATE INDEX "loyalty_transactions_tenant_id_created_at_idx" ON "loyalty_transactions"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "loyalty_transactions_account_id_created_at_idx" ON "loyalty_transactions"("account_id", "created_at");

-- CreateIndex
CREATE INDEX "loyalty_transactions_lot_id_idx" ON "loyalty_transactions"("lot_id");

-- AddForeignKey
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT "loyalty_transactions_lot_id_fkey" FOREIGN KEY ("lot_id") REFERENCES "loyalty_transactions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ─────────────────────────── 2. Programs and tiers ───────────────────────────
-- One active program per tenant.
CREATE UNIQUE INDEX loyalty_programs_one_active_key ON "loyalty_programs" (tenant_id) WHERE is_active;
ALTER TABLE "loyalty_programs" ADD CONSTRAINT loyalty_programs_values_check CHECK (
  points_per_unit > 0 AND unit_amount > 0 AND point_value > 0
  AND (expiry_months IS NULL OR expiry_months BETWEEN 1 AND 120));
ALTER TABLE "loyalty_tiers" ADD CONSTRAINT loyalty_tiers_values_check CHECK (
  min_points >= 0 AND discount_percent >= 0 AND discount_percent <= 100);
-- balance >= 0 is loyalty_accounts_balance_check (20261112000200).
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT loyalty_accounts_lifetime_check CHECK (lifetime_points >= 0);

-- ─────────────────────────── 3. Ledger integrity ───────────────────────────
-- Signed points: credits > 0, debits < 0. EARN is a credit, REDEEM and EXPIRE are debits;
-- ADJUST and REVERSAL go either way.
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT loyalty_transactions_points_check CHECK (
  points <> 0 AND CASE type
    WHEN 'EARN' THEN points > 0
    WHEN 'REDEEM' THEN points < 0
    WHEN 'EXPIRE' THEN points < 0
    ELSE true END);
-- An expiry names its lot, a reversal names what it reverses, an adjustment has a reason.
ALTER TABLE "loyalty_transactions" ADD CONSTRAINT loyalty_transactions_link_check CHECK (
  (type <> 'EXPIRE' OR lot_id IS NOT NULL)
  AND (type <> 'REVERSAL' OR reversal_of_id IS NOT NULL OR lot_id IS NOT NULL)
  AND (type <> 'ADJUST' OR (note IS NOT NULL AND length(btrim(note)) > 0)));

-- Idempotency: one earning per invoice, one redemption per folio payment.
CREATE UNIQUE INDEX loyalty_transactions_source_key ON "loyalty_transactions" (tenant_id, type, source_type, source_id)
  WHERE type IN ('EARN', 'REDEEM') AND source_id IS NOT NULL;
-- A lot expires once; a credit note reverses an earning once.
CREATE UNIQUE INDEX loyalty_transactions_expire_lot_key ON "loyalty_transactions" (lot_id) WHERE type = 'EXPIRE';
CREATE UNIQUE INDEX loyalty_transactions_credit_note_key ON "loyalty_transactions" (source_id, lot_id)
  WHERE type = 'REVERSAL' AND source_type = 'credit_note';

-- Links stay inside the account: the lot is a credit of the same account, an exact reversal is
-- the opposite of a transaction of the same account.
CREATE OR REPLACE FUNCTION hm_loyalty_tx_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
BEGIN
  IF NEW.lot_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM loyalty_transactions l
        WHERE l.id = NEW.lot_id AND l.account_id = NEW.account_id AND l.points > 0) THEN
    RAISE EXCEPTION 'loyalty lot % is not a credit of account %', NEW.lot_id, NEW.account_id
      USING ERRCODE = 'HM002';
  END IF;
  IF NEW.reversal_of_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM loyalty_transactions r
        WHERE r.id = NEW.reversal_of_id AND r.account_id = NEW.account_id AND r.points = -NEW.points) THEN
    RAISE EXCEPTION 'loyalty reversal % does not mirror a transaction of account %', NEW.reversal_of_id, NEW.account_id
      USING ERRCODE = 'HM002';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER loyalty_transactions_link_guard BEFORE INSERT ON "loyalty_transactions" FOR EACH ROW
  EXECUTE FUNCTION hm_loyalty_tx_guard();
