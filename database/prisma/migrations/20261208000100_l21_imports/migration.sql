-- L21 — Data import (EX-20): CSV / Excel import assistant for guests, companies, room types, rooms,
-- rates, future reservations and stock items.
--   * import_jobs / import_rows (already in the initial schema): source description, property, options,
--     resume cursor; rows carry the mapped values, warnings, outcome and external key.
--   * import_templates: saved column mappings per tenant and entity.
--   * import_refs: external key → imported entity (idempotent re-import by `external_ref`), append-only.
--   * import_runs: immutable history of the runs (real imports and simulations), append-only.
--   * a finished job (COMPLETED / FAILED / CANCELLED) can no longer change; its rows are frozen.
-- Section 1 is Prisma's DDL; sections 2+ are hand-written.

-- ─────────────────────────── 1. DDL (prisma migrate diff) ───────────────────────────
-- AlterEnum
ALTER TYPE "import_row_status" ADD VALUE 'SKIPPED';

-- AlterTable
ALTER TABLE "import_jobs" ADD COLUMN     "batch_size" INTEGER NOT NULL DEFAULT 100,
ADD COLUMN     "cursor_row" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "error" TEXT,
ADD COLUMN     "file_hash" CHAR(64),
ADD COLUMN     "file_name" TEXT,
ADD COLUMN     "options" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "property_id" UUID,
ADD COLUMN     "row_count" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "source" JSONB NOT NULL DEFAULT '{}';

-- AlterTable
ALTER TABLE "import_rows" ADD COLUMN     "external_ref" VARCHAR(120),
ADD COLUMN     "mapped" JSONB,
ADD COLUMN     "result" VARCHAR(12),
ADD COLUMN     "warnings" JSONB;

-- CreateTable
CREATE TABLE "import_templates" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entity" TEXT NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "mapping" JSONB NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by" UUID,

    CONSTRAINT "import_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_refs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "entity" TEXT NOT NULL,
    "external_ref" VARCHAR(120) NOT NULL,
    "entity_id" UUID NOT NULL,
    "job_id" UUID,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "import_refs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "import_runs" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "job_id" UUID NOT NULL,
    "entity" TEXT NOT NULL,
    "mode" VARCHAR(10) NOT NULL,
    "status" VARCHAR(10) NOT NULL,
    "property_id" UUID,
    "file_id" UUID,
    "file_name" TEXT,
    "file_hash" CHAR(64),
    "mapping" JSONB NOT NULL DEFAULT '{}',
    "options" JSONB NOT NULL DEFAULT '{}',
    "totals" JSONB NOT NULL DEFAULT '{}',
    "report" JSONB NOT NULL DEFAULT '{}',
    "started_at" TIMESTAMPTZ(6) NOT NULL,
    "finished_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "import_runs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "import_templates_tenant_id_idx" ON "import_templates"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "import_templates_tenant_id_entity_name_key" ON "import_templates"("tenant_id", "entity", "name");

-- CreateIndex
CREATE INDEX "import_refs_tenant_id_idx" ON "import_refs"("tenant_id");

-- CreateIndex
CREATE UNIQUE INDEX "import_refs_tenant_id_entity_external_ref_key" ON "import_refs"("tenant_id", "entity", "external_ref");

-- CreateIndex
CREATE INDEX "import_runs_tenant_id_created_at_idx" ON "import_runs"("tenant_id", "created_at");

-- CreateIndex
CREATE INDEX "import_runs_job_id_idx" ON "import_runs"("job_id");

-- CreateIndex
CREATE INDEX "import_jobs_tenant_id_created_at_idx" ON "import_jobs"("tenant_id", "created_at");

-- AddForeignKey
ALTER TABLE "import_jobs" ADD CONSTRAINT "import_jobs_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_templates" ADD CONSTRAINT "import_templates_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_refs" ADD CONSTRAINT "import_refs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "import_runs" ADD CONSTRAINT "import_runs_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "import_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;



-- ─────────────────────────── 2. Integrity ───────────────────────────
ALTER TABLE "import_jobs" ADD CONSTRAINT import_jobs_check CHECK (
  batch_size BETWEEN 1 AND 1000 AND cursor_row >= 0 AND row_count >= 0);
ALTER TABLE "import_rows" ADD CONSTRAINT import_rows_check CHECK (
  result IS NULL OR result IN ('CREATED', 'UPDATED', 'SKIPPED', 'FAILED', 'SIMULATED'));
ALTER TABLE "import_templates" ADD CONSTRAINT import_templates_check CHECK (length(btrim(name)) >= 1);
ALTER TABLE "import_runs" ADD CONSTRAINT import_runs_check CHECK (
  mode IN ('LIVE', 'DRY_RUN') AND status IN ('COMPLETED', 'FAILED', 'CANCELLED') AND finished_at >= started_at);
CREATE INDEX "import_rows_job_id_status_idx" ON "import_rows"("job_id", "status");

-- ─────────────────────────── 3. Append-only history ───────────────────────────
REVOKE UPDATE, DELETE ON "import_runs" FROM hm_app;
REVOKE UPDATE, DELETE ON "import_refs" FROM hm_app;
CREATE TRIGGER import_runs_append_only BEFORE UPDATE OR DELETE ON "import_runs" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();
CREATE TRIGGER import_refs_append_only BEFORE UPDATE OR DELETE ON "import_refs" FOR EACH ROW EXECUTE FUNCTION hm_reject_mutation();

-- A finished job keeps its outcome: status, totals, mapping, options and file cannot change any more
-- and the job cannot be deleted; its rows are frozen with it.
CREATE OR REPLACE FUNCTION hm_import_job_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
BEGIN
  IF OLD.status IN ('COMPLETED', 'FAILED', 'CANCELLED') THEN
    IF TG_OP = 'DELETE' THEN
      RAISE EXCEPTION 'DELETE on import_jobs is forbidden: a finished import is part of the history'
        USING ERRCODE = 'HM001';
    END IF;
    IF NEW.status IS DISTINCT FROM OLD.status OR NEW.totals IS DISTINCT FROM OLD.totals
       OR NEW.mapping IS DISTINCT FROM OLD.mapping OR NEW.file_id IS DISTINCT FROM OLD.file_id
       OR NEW.entity IS DISTINCT FROM OLD.entity OR NEW.options IS DISTINCT FROM OLD.options THEN
      RAISE EXCEPTION 'UPDATE on import_jobs is forbidden: the import is finished (append-only history)'
        USING ERRCODE = 'HM001';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER import_jobs_finished_guard BEFORE UPDATE OR DELETE ON "import_jobs" FOR EACH ROW EXECUTE FUNCTION hm_import_job_guard();

CREATE OR REPLACE FUNCTION hm_import_row_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  st text;
  jid uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.job_id ELSE NEW.job_id END;
BEGIN
  SELECT status::text INTO st FROM import_jobs WHERE id = jid;
  IF st IN ('COMPLETED', 'FAILED', 'CANCELLED') THEN
    -- Retention (personal data): the purge job redacts the cell values of old imports, nothing else.
    IF TG_OP = 'UPDATE' AND current_setting('hm.import_purge', true) = 'on'
       AND (to_jsonb(NEW) - 'payload' - 'mapped' - 'errors' - 'warnings' - 'updated_at')
           IS NOT DISTINCT FROM (to_jsonb(OLD) - 'payload' - 'mapped' - 'errors' - 'warnings' - 'updated_at') THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION '% on import_rows is forbidden: the import is finished (append-only history)', TG_OP
      USING ERRCODE = 'HM001';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER import_rows_finished_guard BEFORE UPDATE OR DELETE ON "import_rows" FOR EACH ROW EXECUTE FUNCTION hm_import_row_guard();

-- ─────────────────────────── 4. RLS and grants ───────────────────────────
ALTER TABLE "import_templates" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "import_templates" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "import_templates" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "import_refs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "import_refs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "import_refs" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "import_runs" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "import_runs" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "import_runs" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "import_templates" TO hm_app;
GRANT SELECT, INSERT ON "import_refs" TO hm_app;
GRANT SELECT, INSERT ON "import_runs" TO hm_app;

-- ─────────────────────────── 5. Existing tenants ───────────────────────────
-- The system role « Manager » of the tenants created before L21 gains `imports.*` (new tenants get
-- it from SYSTEM_ROLE_PERMISSIONS). The permission caches follow the next perm_ver bump.
INSERT INTO "role_permissions" (id, tenant_id, role_id, permission_key)
SELECT gen_random_uuid(), r.tenant_id, r.id, 'imports.*'
  FROM "roles" r
 WHERE r.is_system AND r.name = 'Manager'
   AND NOT EXISTS (SELECT 1 FROM "role_permissions" rp WHERE rp.role_id = r.id AND rp.permission_key = 'imports.*');
