-- L10 Staff & HR (OP-40..OP-43, OP-45): employee file (sensitive data, PIN lock), shift planning,
-- timeclock with append-only corrections, leave types and balances, task comments.
-- Additive: new columns, five new tables (RLS), constraints.

-- AlterEnum
ALTER TYPE "time_entry_source" ADD VALUE 'MANUAL';

-- AlterTable
ALTER TABLE "employees" ADD COLUMN     "email" TEXT,
ADD COLUMN     "end_date" DATE,
ADD COLUMN     "id_number_enc" TEXT,
ADD COLUMN     "matricule" TEXT,
ADD COLUMN     "pin_failed_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pin_locked_until" TIMESTAMPTZ(6),
ADD COLUMN     "pin_set_at" TIMESTAMPTZ(6),
ADD COLUMN     "salary_amount" BIGINT,
ADD COLUMN     "salary_currency" CHAR(3);

-- AlterTable
ALTER TABLE "therapists" ADD COLUMN     "hours_source" TEXT NOT NULL DEFAULT 'MANUAL';

-- AlterTable
ALTER TABLE "shift_templates" ADD COLUMN     "color" TEXT,
ADD COLUMN     "is_active" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "staff_schedules" ADD COLUMN     "break_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "created_by" UUID,
ADD COLUMN     "department_id" UUID,
ADD COLUMN     "published_at" TIMESTAMPTZ(6),
ADD COLUMN     "published_by" UUID;

-- AlterTable
ALTER TABLE "time_entries" ADD COLUMN     "corrected_at" TIMESTAMPTZ(6),
ADD COLUMN     "corrected_by" UUID,
ADD COLUMN     "created_by" UUID,
ADD COLUMN     "early_leave_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "late_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "note" TEXT,
ADD COLUMN     "overtime_minutes" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "work_date" DATE,
ADD COLUMN     "worked_minutes" INTEGER;

-- AlterTable
ALTER TABLE "leaves" ADD COLUMN     "created_by" UUID,
ADD COLUMN     "days" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "decided_at" TIMESTAMPTZ(6),
ADD COLUMN     "decision_note" TEXT;

-- AlterTable
ALTER TABLE "tasks" ADD COLUMN     "completed_by" UUID,
ADD COLUMN     "started_at" TIMESTAMPTZ(6);

-- CreateTable
CREATE TABLE "leave_types" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name_i18n" JSONB NOT NULL,
    "color" TEXT,
    "paid" BOOLEAN NOT NULL DEFAULT true,
    "annual_days" INTEGER,
    "requires_approval" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "leave_balances" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "type_code" TEXT NOT NULL,
    "year" INTEGER NOT NULL,
    "allowance_days" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "leave_balances_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "time_entry_corrections" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "time_entry_id" UUID NOT NULL,
    "before_clock_in_at" TIMESTAMPTZ(6) NOT NULL,
    "before_clock_out_at" TIMESTAMPTZ(6),
    "after_clock_in_at" TIMESTAMPTZ(6) NOT NULL,
    "after_clock_out_at" TIMESTAMPTZ(6),
    "reason" TEXT NOT NULL,
    "corrected_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "time_entry_corrections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "task_comments" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "task_id" UUID NOT NULL,
    "author_id" UUID NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "task_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "employee_documents" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "employee_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "uploaded_by" UUID,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "employee_documents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "leave_types_tenant_id_idx" ON "leave_types"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "leave_types_tenant_id_code_key" ON "leave_types"("tenant_id", "code");

-- CreateIndex
CREATE INDEX "leave_balances_tenant_id_idx" ON "leave_balances"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "leave_balances_employee_id_type_code_year_key" ON "leave_balances"("employee_id", "type_code", "year");

-- CreateIndex
CREATE INDEX "time_entry_corrections_tenant_id_idx" ON "time_entry_corrections"("tenant_id");

-- CreateIndex
CREATE INDEX "time_entry_corrections_time_entry_id_idx" ON "time_entry_corrections"("time_entry_id");

-- CreateIndex
CREATE INDEX "task_comments_tenant_id_idx" ON "task_comments"("tenant_id");

-- CreateIndex
CREATE INDEX "task_comments_task_id_idx" ON "task_comments"("task_id");

-- CreateIndex
CREATE INDEX "employee_documents_tenant_id_idx" ON "employee_documents"("tenant_id");

-- CreateIndex
CREATE INDEX "employee_documents_employee_id_idx" ON "employee_documents"("employee_id");

-- CreateIndex
CREATE UNIQUE INDEX "employees_tenant_id_matricule_key" ON "employees"("tenant_id", "matricule");

-- CreateIndex
CREATE INDEX "staff_schedules_tenant_id_department_id_date_idx" ON "staff_schedules"("tenant_id", "department_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "staff_schedules_employee_id_date_key" ON "staff_schedules"("employee_id", "date");

-- CreateIndex
CREATE INDEX "time_entries_tenant_id_work_date_idx" ON "time_entries"("tenant_id", "work_date");

-- CreateIndex
CREATE INDEX "leaves_tenant_id_from_date_to_date_idx" ON "leaves"("tenant_id", "from_date", "to_date");

-- AddForeignKey
ALTER TABLE "staff_schedules" ADD CONSTRAINT "staff_schedules_department_id_fkey" FOREIGN KEY ("department_id") REFERENCES "departments"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_types" ADD CONSTRAINT "leave_types_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_entry_corrections" ADD CONSTRAINT "time_entry_corrections_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "time_entry_corrections" ADD CONSTRAINT "time_entry_corrections_time_entry_id_fkey" FOREIGN KEY ("time_entry_id") REFERENCES "time_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "task_comments" ADD CONSTRAINT "task_comments_task_id_fkey" FOREIGN KEY ("task_id") REFERENCES "tasks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "employee_documents" ADD CONSTRAINT "employee_documents_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employees"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ─────────────────────────── L10 business rules (not modelled by Prisma) ───────────────────────────

-- RLS on the new tenant tables (doc 04 §1).
ALTER TABLE "leave_types" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_types" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "leave_types" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "leave_balances" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "leave_balances" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "leave_balances" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "time_entry_corrections" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "time_entry_corrections" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "time_entry_corrections" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "task_comments" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "task_comments" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "task_comments" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "employee_documents" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "employee_documents" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "employee_documents" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "leave_types" TO hm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "leave_balances" TO hm_app;
GRANT SELECT, INSERT ON "time_entry_corrections" TO hm_app;
GRANT SELECT, INSERT, DELETE ON "task_comments" TO hm_app;
GRANT SELECT, INSERT, UPDATE ON "employee_documents" TO hm_app;

-- Time entries are corrected (append-only history), never deleted by the application.
REVOKE DELETE ON "time_entries" FROM hm_app;

-- One open clock-in per employee at a time.
CREATE UNIQUE INDEX "time_entries_one_open_per_employee" ON "time_entries" ("employee_id") WHERE "clock_out_at" IS NULL;

ALTER TABLE "time_entries" ADD CONSTRAINT "time_entries_period_check"
  CHECK (clock_out_at IS NULL OR clock_out_at >= clock_in_at);
ALTER TABLE "staff_schedules" ADD CONSTRAINT "staff_schedules_period_check" CHECK (end_at > start_at AND break_minutes >= 0);
ALTER TABLE "shift_templates" ADD CONSTRAINT "shift_templates_values_check"
  CHECK (start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND end_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
         AND start_time <> end_time AND break_minutes >= 0);
ALTER TABLE "leaves" ADD CONSTRAINT "leaves_period_check" CHECK (to_date >= from_date AND days >= 0);
ALTER TABLE "leave_balances" ADD CONSTRAINT "leave_balances_values_check" CHECK (allowance_days >= 0);
ALTER TABLE "employees" ADD CONSTRAINT "employees_salary_check" CHECK (salary_amount IS NULL OR salary_amount >= 0);
ALTER TABLE "therapists" ADD CONSTRAINT "therapists_hours_source_check" CHECK (hours_source IN ('MANUAL', 'HR'));
