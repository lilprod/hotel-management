-- L14 Maintenance & housekeeping: additive columns, weekly preventive frequency, lost & found journal.

-- Preventive plans can recur every N weeks.
ALTER TYPE "preventive_frequency" ADD VALUE IF NOT EXISTS 'WEEKS';

-- Maintenance requests: free location (zone), SLA deadline and the preventive due date
-- (idempotent generation: one request per plan and due date).
ALTER TABLE "maintenance_requests" ADD COLUMN "location" TEXT;
ALTER TABLE "maintenance_requests" ADD COLUMN "due_at" TIMESTAMPTZ(6);
ALTER TABLE "maintenance_requests" ADD COLUMN "preventive_due_date" DATE;
CREATE UNIQUE INDEX "maintenance_requests_preventive_plan_id_preventive_due_date_key"
  ON "maintenance_requests"("preventive_plan_id", "preventive_due_date");

-- Work orders: deadline, parts used (hook for the stock lot) and their cost in whole minor units.
ALTER TABLE "work_orders" ADD COLUMN "due_at" TIMESTAMPTZ(6);
ALTER TABLE "work_orders" ADD COLUMN "parts" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "work_orders" ADD COLUMN "parts_cost" BIGINT NOT NULL DEFAULT 0;
ALTER TABLE "work_orders" ADD CONSTRAINT work_orders_parts_cost_check CHECK (parts_cost >= 0);

-- Preventive plans: priority of the generated requests.
ALTER TABLE "preventive_plans" ADD COLUMN "priority" "priority" NOT NULL DEFAULT 'NORMAL';

-- Housekeeping tasks (plan of the day): ordering, estimate, inspection; one task per room/day/type.
ALTER TABLE "hk_tasks" ADD COLUMN "sort_order" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "hk_tasks" ADD COLUMN "estimated_minutes" INTEGER;
ALTER TABLE "hk_tasks" ADD COLUMN "inspected_at" TIMESTAMPTZ(6);
ALTER TABLE "hk_tasks" ADD COLUMN "inspected_by" UUID;
CREATE UNIQUE INDEX "hk_tasks_room_id_date_type_key" ON "hk_tasks"("room_id", "date", "type");

-- Lost & found: storage place, restitution, disposal.
ALTER TABLE "lost_found_items" ADD COLUMN "storage_location" TEXT;
ALTER TABLE "lost_found_items" ADD COLUMN "returned_to" TEXT;
ALTER TABLE "lost_found_items" ADD COLUMN "disposal_due_at" DATE;
ALTER TABLE "lost_found_items" ADD COLUMN "disposal_kind" TEXT;
ALTER TABLE "lost_found_items" ADD COLUMN "disposed_at" TIMESTAMPTZ(6);
CREATE INDEX "lost_found_items_status_disposal_due_at_idx" ON "lost_found_items"("status", "disposal_due_at");

-- Append-only journal of a lost & found item.
CREATE TABLE "lost_found_events" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "action" TEXT NOT NULL,
    "note" TEXT,
    "user_id" UUID,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lost_found_events_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "lost_found_events_item_id_at_idx" ON "lost_found_events"("item_id", "at");
CREATE INDEX "lost_found_events_tenant_id_idx" ON "lost_found_events"("tenant_id");
ALTER TABLE "lost_found_events" ADD CONSTRAINT "lost_found_events_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "lost_found_events" ADD CONSTRAINT "lost_found_events_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "lost_found_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "lost_found_events" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "lost_found_events" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "lost_found_events" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT ON "lost_found_events" TO hm_app;
CREATE TRIGGER lost_found_events_append_only BEFORE UPDATE OR DELETE ON "lost_found_events" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();
