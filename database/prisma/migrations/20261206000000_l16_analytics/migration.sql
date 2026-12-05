-- L16 Dashboards, reports and scheduled sends (OP-100..OP-104).
-- Additive: two tables (RLS + FORCE), three enums and two read-path indexes. The aggregates of
-- the closed days already exist (daily_stats_property / daily_stats_department, fed by the
-- night audit); nothing else is changed.

-- CreateEnum
CREATE TYPE "report_frequency" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "report_format" AS ENUM ('CSV', 'XLSX', 'PDF');

-- CreateEnum
CREATE TYPE "report_delivery_status" AS ENUM ('SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID,
    "report_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "frequency" "report_frequency" NOT NULL,
    "weekday" INTEGER,
    "month_day" INTEGER,
    "send_time" TEXT NOT NULL DEFAULT '07:00',
    "timezone" TEXT NOT NULL DEFAULT 'Africa/Lome',
    "formats" "report_format"[],
    "locale" TEXT NOT NULL DEFAULT 'fr',
    "recipient_user_ids" UUID[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "next_run_at" TIMESTAMPTZ(6),
    "last_run_at" TIMESTAMPTZ(6),
    "created_by" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_deliveries" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "schedule_id" UUID NOT NULL,
    "run_key" TEXT NOT NULL,
    "report_key" TEXT NOT NULL,
    "period_from" DATE,
    "period_to" DATE,
    "status" "report_delivery_status" NOT NULL,
    "formats" "report_format"[],
    "recipients" JSONB NOT NULL DEFAULT '[]',
    "file_ids" UUID[],
    "error" TEXT,
    "sent_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "report_schedules_tenant_id_idx" ON "report_schedules"("tenant_id");

-- CreateIndex
CREATE INDEX "report_schedules_is_active_next_run_at_idx" ON "report_schedules"("is_active", "next_run_at");

-- CreateIndex
CREATE INDEX "report_schedules_property_id_idx" ON "report_schedules"("property_id");

-- CreateIndex
CREATE INDEX "report_deliveries_tenant_id_created_at_idx" ON "report_deliveries"("tenant_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "report_deliveries_schedule_id_run_key_key" ON "report_deliveries"("schedule_id", "run_key");

-- CreateIndex
CREATE INDEX "appointments_property_id_business_date_idx" ON "appointments"("property_id", "business_date");

-- CreateIndex
CREATE INDEX "maintenance_requests_property_id_created_at_idx" ON "maintenance_requests"("property_id", "created_at");

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_deliveries" ADD CONSTRAINT "report_deliveries_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- L16 business rules (not modelled by Prisma)

ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_shape_check" CHECK (
  (weekday IS NULL OR weekday BETWEEN 1 AND 7)
  AND (month_day IS NULL OR month_day BETWEEN 1 AND 28)
  AND send_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
  AND cardinality(formats) > 0
  AND cardinality(recipient_user_ids) > 0
  AND (frequency <> 'WEEKLY' OR weekday IS NOT NULL)
  AND (frequency <> 'MONTHLY' OR month_day IS NOT NULL)
);

-- RLS on the new tenant tables (doc 04 section 1).
ALTER TABLE "report_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_schedules" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "report_deliveries" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "report_deliveries" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "report_deliveries" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "report_schedules" TO hm_app;
GRANT SELECT, INSERT, UPDATE ON "report_deliveries" TO hm_app;
