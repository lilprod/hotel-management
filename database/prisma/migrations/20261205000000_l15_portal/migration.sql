-- L15 Customer portal (PC-01..PC-07): Standard-plan booking requests and guest erasure requests.
-- Additive: two new tables (RLS + FORCE), three enums, constraints. Deposits, guest requests and
-- guest accounts already exist (init).

-- CreateEnum
CREATE TYPE "booking_request_status" AS ENUM ('PENDING', 'CONVERTED', 'DECLINED');

-- CreateEnum
CREATE TYPE "data_request_kind" AS ENUM ('DELETION');

-- CreateEnum
CREATE TYPE "data_request_status" AS ENUM ('PENDING', 'DONE', 'REJECTED');

-- CreateTable
CREATE TABLE "booking_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "guest_id" UUID,
    "first_name" TEXT NOT NULL,
    "last_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "arrival" DATE NOT NULL,
    "departure" DATE NOT NULL,
    "adults" INTEGER NOT NULL DEFAULT 1,
    "children" INTEGER NOT NULL DEFAULT 0,
    "message" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'fr',
    "status" "booking_request_status" NOT NULL DEFAULT 'PENDING',
    "reservation_id" UUID,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "decline_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "booking_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "guest_data_requests" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "guest_id" UUID NOT NULL,
    "kind" "data_request_kind" NOT NULL DEFAULT 'DELETION',
    "status" "data_request_status" NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "decision_note" TEXT,
    "handled_by" UUID,
    "handled_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "guest_data_requests_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "booking_requests_tenant_id_status_created_at_idx" ON "booking_requests"("tenant_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "booking_requests_property_id_idx" ON "booking_requests"("property_id");

-- CreateIndex
CREATE INDEX "booking_requests_guest_id_idx" ON "booking_requests"("guest_id");

-- CreateIndex
CREATE INDEX "booking_requests_reservation_id_idx" ON "booking_requests"("reservation_id");

-- CreateIndex
CREATE INDEX "guest_data_requests_tenant_id_status_idx" ON "guest_data_requests"("tenant_id", "status");

-- CreateIndex
CREATE INDEX "guest_data_requests_guest_id_idx" ON "guest_data_requests"("guest_id");

-- AddForeignKey
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_data_requests" ADD CONSTRAINT "guest_data_requests_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "guest_data_requests" ADD CONSTRAINT "guest_data_requests_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- L15 business rules (not modelled by Prisma)

ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_period_check" CHECK (departure > arrival AND adults >= 1 AND children >= 0);
ALTER TABLE "booking_requests" ADD CONSTRAINT "booking_requests_converted_check" CHECK (status <> 'CONVERTED' OR reservation_id IS NOT NULL);

-- RLS on the new tenant tables (doc 04 section 1).
ALTER TABLE "booking_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "booking_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "booking_requests" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "guest_data_requests" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "guest_data_requests" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "guest_data_requests" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE ON "booking_requests" TO hm_app;
GRANT SELECT, INSERT, UPDATE ON "guest_data_requests" TO hm_app;
