-- L11 Restaurant / points of sale (OP-50..OP-54): kitchen workflow, discounts and cancellations
-- trail, resident priority, immutability of closed orders. Additive only.

-- Kitchen item statuses: PENDING -> SENT -> PREPARING -> READY -> SERVED (VOID anywhere before).
ALTER TYPE "order_item_status" ADD VALUE IF NOT EXISTS 'PREPARING';
ALTER TYPE "order_item_status" ADD VALUE IF NOT EXISTS 'READY';

CREATE TYPE "order_adjustment_kind" AS ENUM ('DISCOUNT', 'COMP', 'VOID_ITEM', 'VOID_ORDER');

-- Outlets: kitchen set-up (stations, screen, printer) and table-reservation rules.
ALTER TABLE "outlets" ADD COLUMN "kitchen_config" JSONB;
ALTER TABLE "outlets" ADD COLUMN "reservation_config" JSONB;

-- Menu items: kitchen station, option groups, display order.
ALTER TABLE "menu_items" ADD COLUMN "station" TEXT;
ALTER TABLE "menu_items" ADD COLUMN "modifier_groups" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "menu_items" ADD COLUMN "sort" INTEGER NOT NULL DEFAULT 0;

-- Orders: linked guest, bill split, discounts, business date, bill request, cancellation.
ALTER TABLE "orders" ADD COLUMN "guest_id" UUID;
ALTER TABLE "orders" ADD COLUMN "parent_order_id" UUID;
ALTER TABLE "orders" ADD COLUMN "discount_total" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "orders" ADD COLUMN "business_date" DATE;
ALTER TABLE "orders" ADD COLUMN "bill_requested_at" TIMESTAMPTZ(6);
ALTER TABLE "orders" ADD COLUMN "closed_by" UUID;
ALTER TABLE "orders" ADD COLUMN "void_reason" TEXT;
ALTER TABLE "orders" ADD COLUMN "voided_at" TIMESTAMPTZ(6);
ALTER TABLE "orders" ADD COLUMN "voided_by" UUID;
ALTER TABLE "orders" ADD CONSTRAINT "orders_discount_total_check" CHECK (discount_total >= 0);
ALTER TABLE "orders" ADD CONSTRAINT "orders_void_reason_check" CHECK (status <> 'VOID' OR void_reason IS NOT NULL);
ALTER TABLE "orders" ADD CONSTRAINT "orders_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_parent_order_id_fkey" FOREIGN KEY ("parent_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "orders_guest_id_idx" ON "orders"("guest_id");
CREATE INDEX "orders_parent_order_id_idx" ON "orders"("parent_order_id");
CREATE INDEX "orders_tenant_id_property_id_business_date_idx" ON "orders"("tenant_id", "property_id", "business_date");

-- Order items: tax, department, station, note, line discount / offered, allergy alerts, timestamps.
ALTER TABLE "order_items" ADD COLUMN "tax_id" UUID;
ALTER TABLE "order_items" ADD COLUMN "department_code" TEXT;
ALTER TABLE "order_items" ADD COLUMN "station" TEXT;
ALTER TABLE "order_items" ADD COLUMN "note" TEXT;
ALTER TABLE "order_items" ADD COLUMN "discount_amount" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "order_items" ADD COLUMN "discount_reason" TEXT;
ALTER TABLE "order_items" ADD COLUMN "is_complimentary" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "order_items" ADD COLUMN "comp_reason" TEXT;
ALTER TABLE "order_items" ADD COLUMN "allergy_alerts" JSONB;
ALTER TABLE "order_items" ADD COLUMN "preparing_at" TIMESTAMPTZ(6);
ALTER TABLE "order_items" ADD COLUMN "ready_at" TIMESTAMPTZ(6);
ALTER TABLE "order_items" ADD COLUMN "served_at" TIMESTAMPTZ(6);
ALTER TABLE "order_items" ADD COLUMN "voided_at" TIMESTAMPTZ(6);
ALTER TABLE "order_items" ADD COLUMN "voided_by" UUID;
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_qty_check" CHECK (qty > 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_amounts_check" CHECK (unit_price >= 0 AND discount_amount >= 0);
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_tax_id_fkey" FOREIGN KEY ("tax_id") REFERENCES "taxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "order_items_tax_id_idx" ON "order_items"("tax_id");

-- Table reservations: contact phone, link to the in-house stay.
ALTER TABLE "table_reservations" ADD COLUMN "stay_id" UUID;
ALTER TABLE "table_reservations" ADD COLUMN "phone" TEXT;
ALTER TABLE "table_reservations" ADD CONSTRAINT "table_reservations_party_size_check" CHECK (party_size > 0 AND end_at > start_at);
ALTER TABLE "table_reservations" ADD CONSTRAINT "table_reservations_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stays"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "table_reservations_stay_id_idx" ON "table_reservations"("stay_id");
CREATE INDEX "table_reservations_outlet_id_start_at_idx" ON "table_reservations"("outlet_id", "start_at");

-- Append-only trail of discounts, offered items and cancellations (OP-54).
CREATE TABLE "order_adjustments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "order_item_id" UUID,
    "kind" "order_adjustment_kind" NOT NULL,
    "amount" BIGINT NOT NULL,
    "percent" INTEGER,
    "reason" TEXT NOT NULL,
    "business_date" DATE NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "order_adjustments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_adjustments_amount_check" CHECK (amount >= 0),
    CONSTRAINT "order_adjustments_reason_check" CHECK (length(btrim(reason)) >= 3)
);
CREATE INDEX "order_adjustments_tenant_id_business_date_idx" ON "order_adjustments"("tenant_id", "business_date");
CREATE INDEX "order_adjustments_order_id_idx" ON "order_adjustments"("order_id");
CREATE INDEX "order_adjustments_order_item_id_idx" ON "order_adjustments"("order_item_id");
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_adjustments" ADD CONSTRAINT "order_adjustments_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "order_adjustments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "order_adjustments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "order_adjustments" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT ON "order_adjustments" TO hm_app;
CREATE TRIGGER order_adjustments_append_only BEFORE UPDATE OR DELETE ON "order_adjustments" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();

-- A closed order (PAID, CHARGED_TO_ROOM, VOID) is immutable. The only change allowed is its
-- cancellation (PAID / CHARGED_TO_ROOM -> VOID) with its reason; its lines never change.
CREATE OR REPLACE FUNCTION hm_order_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  allowed text[] := ARRAY['status', 'void_reason', 'voided_at', 'voided_by', 'updated_at'];
BEGIN
  IF OLD.status NOT IN ('PAID', 'CHARGED_TO_ROOM', 'VOID') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'DELETE on a closed order is forbidden: cancel it instead'
      USING ERRCODE = 'HM001';
  END IF;
  -- A guest merge only re-points the guest.
  IF NEW.status = OLD.status
     AND (to_jsonb(NEW) - ARRAY['guest_id', 'updated_at']) IS NOT DISTINCT FROM (to_jsonb(OLD) - ARRAY['guest_id', 'updated_at']) THEN
    RETURN NEW;
  END IF;
  IF OLD.status = 'VOID' THEN
    RAISE EXCEPTION 'A cancelled order cannot change' USING ERRCODE = 'HM001';
  END IF;
  IF NEW.status <> 'VOID' OR (to_jsonb(NEW) - allowed) IS DISTINCT FROM (to_jsonb(OLD) - allowed) THEN
    RAISE EXCEPTION 'A closed order can only be cancelled (status VOID with a reason)'
      USING ERRCODE = 'HM001';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER orders_restrict_update BEFORE UPDATE OR DELETE ON "orders" FOR EACH ROW
  EXECUTE FUNCTION hm_order_guard();

CREATE OR REPLACE FUNCTION hm_order_item_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  parent_status text;
  parent_id uuid;
BEGIN
  parent_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.order_id ELSE NEW.order_id END;
  SELECT status::text INTO parent_status FROM orders WHERE id = parent_id;
  IF parent_status IN ('PAID', 'CHARGED_TO_ROOM', 'VOID') THEN
    RAISE EXCEPTION 'The lines of a closed order cannot change' USING ERRCODE = 'HM001';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$fn$;
CREATE TRIGGER order_items_restrict_change BEFORE INSERT OR UPDATE OR DELETE ON "order_items" FOR EACH ROW
  EXECUTE FUNCTION hm_order_item_guard();
