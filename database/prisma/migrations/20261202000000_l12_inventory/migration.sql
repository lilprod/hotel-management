-- L12 Stocks (OP-70..OP-76) and minibar (EX-32). Additive only: the stock tables already exist
-- (RLS + grants + append-only trigger on stock_movements); this adds units, thresholds, store kinds,
-- movement valuation / reversal, purchase-order life cycle, reorder suggestions and minibar posting.

-- Purchase order life cycle: ... RECEIVED -> CLOSED (the value is only added here, never used here).
ALTER TYPE "purchase_order_status" ADD VALUE IF NOT EXISTS 'CLOSED';

-- Items: integer unit conversions (purchase -> stock -> consumption), safety stock, sale price.
ALTER TABLE "inventory_items" ADD COLUMN "purchase_unit" TEXT;
ALTER TABLE "inventory_items" ADD COLUMN "purchase_factor" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "inventory_items" ADD COLUMN "consumption_unit" TEXT;
ALTER TABLE "inventory_items" ADD COLUMN "consumption_factor" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "inventory_items" ADD COLUMN "safety_qty" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "inventory_items" ADD COLUMN "sale_price" BIGINT;
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_units_check"
  CHECK (purchase_factor >= 1 AND consumption_factor >= 1);
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_thresholds_check"
  CHECK (min_qty >= 0 AND reorder_qty >= 0 AND safety_qty >= 0 AND avg_cost >= 0
         AND (sale_price IS NULL OR sale_price >= 0) AND (lead_time_days IS NULL OR lead_time_days >= 0));

-- Stock levels: optional per-warehouse thresholds.
ALTER TABLE "stock_levels" ADD COLUMN "min_qty" NUMERIC(14,3);
ALTER TABLE "stock_levels" ADD COLUMN "reorder_qty" NUMERIC(14,3);
ALTER TABLE "stock_levels" ADD CONSTRAINT "stock_levels_thresholds_check"
  CHECK ((min_qty IS NULL OR min_qty >= 0) AND (reorder_qty IS NULL OR reorder_qty >= 0));

-- Warehouses: kind and the point of sale they serve (recipe consumption).
ALTER TABLE "warehouses" ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'STORE';
ALTER TABLE "warehouses" ADD COLUMN "outlet_id" UUID;
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_kind_check"
  CHECK (kind IN ('STORE', 'KITCHEN', 'BAR', 'HOUSEKEEPING', 'MAINTENANCE', 'MINIBAR', 'OTHER'));
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_outlet_id_fkey" FOREIGN KEY ("outlet_id") REFERENCES "outlets"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "warehouses_outlet_id_idx" ON "warehouses"("outlet_id");

-- Movements (immutable): signed quantity, balance after, signed value, counter-entry link.
-- Sign convention: IN > 0 ; OUT / LOSS / CONSUMPTION < 0 ; TRANSFER and ADJUST either way ;
-- a counter-entry (reversal_of_id) always has the opposite sign of the movement it cancels.
ALTER TABLE "stock_movements" ADD COLUMN "reversal_of_id" UUID;
ALTER TABLE "stock_movements" ADD COLUMN "balance_after" NUMERIC(14,3);
ALTER TABLE "stock_movements" ADD COLUMN "total_cost" BIGINT;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "stock_movements"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_qty_check" CHECK (qty <> 0);
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sign_check"
  CHECK (reversal_of_id IS NOT NULL
         OR (type = 'IN' AND qty > 0)
         OR (type IN ('OUT', 'LOSS', 'CONSUMPTION') AND qty < 0)
         OR type IN ('TRANSFER', 'ADJUST'));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_cost_check" CHECK (unit_cost IS NULL OR unit_cost >= 0);
CREATE UNIQUE INDEX "stock_movements_reversal_of_id_key" ON "stock_movements"("reversal_of_id");
CREATE INDEX "stock_movements_tenant_id_created_at_idx" ON "stock_movements"("tenant_id", "created_at");
-- One movement per business source and ingredient (restaurant line, work order, count, minibar):
-- a replayed consumption cannot be posted twice.
CREATE UNIQUE INDEX "stock_movements_source_key"
  ON "stock_movements" (tenant_id, source_type, source_id, item_id, warehouse_id, type)
  WHERE source_type IS NOT NULL AND source_id IS NOT NULL AND reversal_of_id IS NULL;

CREATE OR REPLACE FUNCTION hm_stock_movement_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE o stock_movements%ROWTYPE;
BEGIN
  IF NEW.reversal_of_id IS NOT NULL THEN
    SELECT * INTO o FROM stock_movements WHERE id = NEW.reversal_of_id;
    IF NOT FOUND OR o.tenant_id <> NEW.tenant_id OR o.item_id <> NEW.item_id
       OR o.warehouse_id <> NEW.warehouse_id OR o.type <> NEW.type OR o.qty <> -NEW.qty
       OR o.reversal_of_id IS NOT NULL THEN
      RAISE EXCEPTION 'A stock counter-entry must mirror the movement it cancels' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER stock_movements_guard BEFORE INSERT ON "stock_movements" FOR EACH ROW EXECUTE FUNCTION hm_stock_movement_guard();

-- Suppliers: default delivery lead time.
ALTER TABLE "suppliers" ADD COLUMN "lead_time_days" INTEGER;
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_lead_time_check" CHECK (lead_time_days IS NULL OR lead_time_days >= 0);

-- Purchase orders: life-cycle stamps, cancellation reason, PDF.
ALTER TABLE "purchase_orders" ADD COLUMN "sent_at" TIMESTAMPTZ(6);
ALTER TABLE "purchase_orders" ADD COLUMN "closed_at" TIMESTAMPTZ(6);
ALTER TABLE "purchase_orders" ADD COLUMN "cancelled_at" TIMESTAMPTZ(6);
ALTER TABLE "purchase_orders" ADD COLUMN "cancel_reason" TEXT;
ALTER TABLE "purchase_orders" ADD COLUMN "pdf_file_id" UUID;
ALTER TABLE "purchase_orders" ADD CONSTRAINT "purchase_orders_total_check" CHECK (total >= 0);

ALTER TABLE "purchase_order_lines" ADD COLUMN "purchase_factor" INTEGER NOT NULL DEFAULT 1;
ALTER TABLE "purchase_order_lines" ADD COLUMN "unit" TEXT;
ALTER TABLE "purchase_order_lines" ADD CONSTRAINT "purchase_order_lines_qty_check"
  CHECK (qty > 0 AND received_qty >= 0 AND unit_cost >= 0 AND amount >= 0 AND purchase_factor >= 1);
ALTER TABLE "goods_receipts" ADD COLUMN "reference" TEXT;
ALTER TABLE "goods_receipt_lines" ADD CONSTRAINT "goods_receipt_lines_qty_check" CHECK (qty > 0 AND unit_cost >= 0);

-- Reorder suggestions: the inputs of the computation (explainable), one OPEN row per item and store.
ALTER TABLE "reorder_suggestions" ADD COLUMN "supplier_id" UUID;
ALTER TABLE "reorder_suggestions" ADD COLUMN "current_qty" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "reorder_suggestions" ADD COLUMN "avg_daily" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "reorder_suggestions" ADD COLUMN "lead_days" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "reorder_suggestions" ADD COLUMN "safety_qty" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "reorder_suggestions" ADD COLUMN "on_order_qty" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "reorder_suggestions" ADD COLUMN "run_date" DATE;
ALTER TABLE "reorder_suggestions" ADD CONSTRAINT "reorder_suggestions_supplier_id_fkey" FOREIGN KEY ("supplier_id") REFERENCES "suppliers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "reorder_suggestions" ADD CONSTRAINT "reorder_suggestions_qty_check" CHECK (suggested_qty > 0);
CREATE INDEX "reorder_suggestions_supplier_id_idx" ON "reorder_suggestions"("supplier_id");
CREATE UNIQUE INDEX "reorder_suggestions_open_key" ON "reorder_suggestions" (item_id, warehouse_id) WHERE status = 'OPEN';

-- Physical counts: valuation of the variance at validation.
ALTER TABLE "stock_count_lines" ADD COLUMN "unit_cost" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "stock_count_lines" ADD CONSTRAINT "stock_count_lines_qty_check"
  CHECK (expected_qty >= 0 AND (counted_qty IS NULL OR counted_qty >= 0));

-- Minibar: store the count draws from, amount re-invoiced and posting stamp (one posting per count).
ALTER TABLE "minibar_counts" ADD COLUMN "warehouse_id" UUID;
ALTER TABLE "minibar_counts" ADD COLUMN "currency" CHAR(3) NOT NULL DEFAULT 'XOF';
ALTER TABLE "minibar_counts" ADD COLUMN "total_amount" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "minibar_counts" ADD COLUMN "posted_at" TIMESTAMPTZ(6);
ALTER TABLE "minibar_counts" ADD CONSTRAINT "minibar_counts_total_check" CHECK (total_amount >= 0);
ALTER TABLE "minibar_counts" ADD CONSTRAINT "minibar_counts_warehouse_id_fkey" FOREIGN KEY ("warehouse_id") REFERENCES "warehouses"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "minibar_counts_warehouse_id_idx" ON "minibar_counts"("warehouse_id");
