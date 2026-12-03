-- L13 Spa & activities (OP-60..OP-65, EX-44): availability, slot engine guarantees (GiST exclusion
-- on the busy range incl. preparation / cleaning), settlement, packages and entitlements,
-- activities with locked capacity. Additive: new columns, four new tables (RLS), constraints.


-- AlterTable
ALTER TABLE "activities" ADD COLUMN     "category" TEXT,
ADD COLUMN     "meeting_point" TEXT,
ADD COLUMN     "min_age" INTEGER,
ADD COLUMN     "tax_id" UUID;

-- AlterTable
ALTER TABLE "activity_bookings" ADD COLUMN     "business_date" DATE,
ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "cancelled_by" UUID,
ADD COLUMN     "notes" TEXT,
ADD COLUMN     "package_entitlement_id" UUID,
ADD COLUMN     "participant_names" JSONB,
ADD COLUMN     "settled_at" TIMESTAMPTZ(6),
ADD COLUMN     "settlement" TEXT,
ADD COLUMN     "stay_id" UUID,
ADD COLUMN     "unit_price" BIGINT;

-- AlterTable
ALTER TABLE "activity_slots" ADD COLUMN     "guide_employee_id" UUID,
ADD COLUMN     "notes" TEXT;

-- AlterTable
ALTER TABLE "appointments" ADD COLUMN     "allergy_alerts" JSONB,
ADD COLUMN     "block_end_at" TIMESTAMPTZ(6),
ADD COLUMN     "block_start_at" TIMESTAMPTZ(6),
ADD COLUMN     "buffer_min" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "business_date" DATE,
ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ(6),
ADD COLUMN     "cancelled_by" UUID,
ADD COLUMN     "completed_at" TIMESTAMPTZ(6),
ADD COLUMN     "fee_amount" BIGINT,
ADD COLUMN     "no_show_at" TIMESTAMPTZ(6),
ADD COLUMN     "package_entitlement_id" UUID,
ADD COLUMN     "prep_min" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "reminder_sent_at" TIMESTAMPTZ(6),
ADD COLUMN     "reversal_reason" TEXT,
ADD COLUMN     "reversed_at" TIMESTAMPTZ(6),
ADD COLUMN     "reversed_by" UUID,
ADD COLUMN     "settled_at" TIMESTAMPTZ(6),
ADD COLUMN     "settlement" TEXT,
ADD COLUMN     "started_at" TIMESTAMPTZ(6),
ADD COLUMN     "stay_id" UUID;

-- AlterTable
ALTER TABLE "package_components" ADD COLUMN     "label" TEXT;

-- AlterTable
ALTER TABLE "packages" ADD COLUMN     "code" TEXT,
ADD COLUMN     "rate_plan_id" UUID,
ADD COLUMN     "room_type_id" UUID;

-- AlterTable
ALTER TABLE "spa_services" ADD COLUMN     "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "contraindications" TEXT[] DEFAULT ARRAY[]::TEXT[],
ADD COLUMN     "department_code" TEXT,
ADD COLUMN     "description_i18n" JSONB,
ADD COLUMN     "preferred_therapist_gender" TEXT,
ADD COLUMN     "prep_min" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "sort" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "therapists" ADD COLUMN     "color" TEXT,
ADD COLUMN     "property_id" UUID;

-- AlterTable
ALTER TABLE "treatment_records" ADD COLUMN     "therapist_id" UUID;

-- AlterTable
ALTER TABLE "treatment_rooms" ADD COLUMN     "sort" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "therapist_hours" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "therapist_id" UUID NOT NULL,
    "weekday" SMALLINT NOT NULL,
    "start_min" INTEGER NOT NULL,
    "end_min" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "therapist_hours_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spa_unavailabilities" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "therapist_id" UUID,
    "treatment_room_id" UUID,
    "kind" TEXT NOT NULL,
    "start_at" TIMESTAMPTZ(6) NOT NULL,
    "end_at" TIMESTAMPTZ(6) NOT NULL,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by" UUID,

    CONSTRAINT "spa_unavailabilities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_bookings" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "property_id" UUID NOT NULL,
    "package_id" UUID NOT NULL,
    "reservation_id" UUID,
    "guest_id" UUID NOT NULL,
    "folio_id" UUID,
    "status" TEXT NOT NULL DEFAULT 'BOOKED',
    "arrival" DATE NOT NULL,
    "departure" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'XOF',
    "price" BIGINT NOT NULL,
    "breakdown" JSONB NOT NULL,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "created_by" UUID,

    CONSTRAINT "package_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "package_entitlements" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "package_booking_id" UUID NOT NULL,
    "component_id" UUID NOT NULL,
    "type" "package_component_type" NOT NULL,
    "ref_id" UUID,
    "qty" INTEGER NOT NULL,
    "used" INTEGER NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'XOF',
    "amount" BIGINT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "package_entitlements_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "therapist_hours_tenant_id_idx" ON "therapist_hours"("tenant_id");

-- CreateIndex
CREATE INDEX "therapist_hours_therapist_id_idx" ON "therapist_hours"("therapist_id");

-- CreateIndex
CREATE INDEX "spa_unavailabilities_tenant_id_property_id_start_at_idx" ON "spa_unavailabilities"("tenant_id", "property_id", "start_at");

-- CreateIndex
CREATE INDEX "spa_unavailabilities_property_id_idx" ON "spa_unavailabilities"("property_id");

-- CreateIndex
CREATE INDEX "spa_unavailabilities_therapist_id_idx" ON "spa_unavailabilities"("therapist_id");

-- CreateIndex
CREATE INDEX "spa_unavailabilities_treatment_room_id_idx" ON "spa_unavailabilities"("treatment_room_id");

-- CreateIndex
CREATE INDEX "package_bookings_tenant_id_guest_id_idx" ON "package_bookings"("tenant_id", "guest_id");

-- CreateIndex
CREATE INDEX "package_bookings_property_id_idx" ON "package_bookings"("property_id");

-- CreateIndex
CREATE INDEX "package_bookings_package_id_idx" ON "package_bookings"("package_id");

-- CreateIndex
CREATE INDEX "package_bookings_reservation_id_idx" ON "package_bookings"("reservation_id");

-- CreateIndex
CREATE INDEX "package_bookings_guest_id_idx" ON "package_bookings"("guest_id");

-- CreateIndex
CREATE INDEX "package_bookings_folio_id_idx" ON "package_bookings"("folio_id");

-- CreateIndex
CREATE INDEX "package_entitlements_tenant_id_idx" ON "package_entitlements"("tenant_id");

-- CreateIndex
CREATE INDEX "package_entitlements_package_booking_id_idx" ON "package_entitlements"("package_booking_id");

-- CreateIndex
CREATE INDEX "package_entitlements_component_id_idx" ON "package_entitlements"("component_id");

-- CreateIndex
CREATE INDEX "activities_tax_id_idx" ON "activities"("tax_id");

-- CreateIndex
CREATE INDEX "activity_bookings_stay_id_idx" ON "activity_bookings"("stay_id");

-- CreateIndex
CREATE INDEX "activity_bookings_package_entitlement_id_idx" ON "activity_bookings"("package_entitlement_id");

-- CreateIndex
CREATE INDEX "activity_slots_guide_employee_id_idx" ON "activity_slots"("guide_employee_id");

-- CreateIndex
CREATE INDEX "appointments_stay_id_idx" ON "appointments"("stay_id");

-- CreateIndex
CREATE INDEX "appointments_package_entitlement_id_idx" ON "appointments"("package_entitlement_id");

-- CreateIndex
CREATE INDEX "packages_room_type_id_idx" ON "packages"("room_type_id");

-- CreateIndex
CREATE INDEX "packages_rate_plan_id_idx" ON "packages"("rate_plan_id");

-- CreateIndex
CREATE INDEX "therapists_property_id_idx" ON "therapists"("property_id");

-- CreateIndex
CREATE INDEX "treatment_records_therapist_id_idx" ON "treatment_records"("therapist_id");

-- AddForeignKey
ALTER TABLE "therapists" ADD CONSTRAINT "therapists_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stays"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_package_entitlement_id_fkey" FOREIGN KEY ("package_entitlement_id") REFERENCES "package_entitlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "treatment_records" ADD CONSTRAINT "treatment_records_therapist_id_fkey" FOREIGN KEY ("therapist_id") REFERENCES "therapists"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_room_type_id_fkey" FOREIGN KEY ("room_type_id") REFERENCES "room_types"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "packages" ADD CONSTRAINT "packages_rate_plan_id_fkey" FOREIGN KEY ("rate_plan_id") REFERENCES "rate_plans"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activities" ADD CONSTRAINT "activities_tax_id_fkey" FOREIGN KEY ("tax_id") REFERENCES "taxes"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_slots" ADD CONSTRAINT "activity_slots_guide_employee_id_fkey" FOREIGN KEY ("guide_employee_id") REFERENCES "employees"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_bookings" ADD CONSTRAINT "activity_bookings_stay_id_fkey" FOREIGN KEY ("stay_id") REFERENCES "stays"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "activity_bookings" ADD CONSTRAINT "activity_bookings_package_entitlement_id_fkey" FOREIGN KEY ("package_entitlement_id") REFERENCES "package_entitlements"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "therapist_hours" ADD CONSTRAINT "therapist_hours_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "therapist_hours" ADD CONSTRAINT "therapist_hours_therapist_id_fkey" FOREIGN KEY ("therapist_id") REFERENCES "therapists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_therapist_id_fkey" FOREIGN KEY ("therapist_id") REFERENCES "therapists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_treatment_room_id_fkey" FOREIGN KEY ("treatment_room_id") REFERENCES "treatment_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_property_id_fkey" FOREIGN KEY ("property_id") REFERENCES "properties"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_package_id_fkey" FOREIGN KEY ("package_id") REFERENCES "packages"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_reservation_id_fkey" FOREIGN KEY ("reservation_id") REFERENCES "reservations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_guest_id_fkey" FOREIGN KEY ("guest_id") REFERENCES "guests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_folio_id_fkey" FOREIGN KEY ("folio_id") REFERENCES "folios"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_entitlements" ADD CONSTRAINT "package_entitlements_tenant_id_fkey" FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_entitlements" ADD CONSTRAINT "package_entitlements_package_booking_id_fkey" FOREIGN KEY ("package_booking_id") REFERENCES "package_bookings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "package_entitlements" ADD CONSTRAINT "package_entitlements_component_id_fkey" FOREIGN KEY ("component_id") REFERENCES "package_components"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- ─────────────────────────── L13 business rules (not modelled by Prisma) ───────────────────────────

-- RLS on the new tenant tables (doc 04 §1).
ALTER TABLE "therapist_hours" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "therapist_hours" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "therapist_hours" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "spa_unavailabilities" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "spa_unavailabilities" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "spa_unavailabilities" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "package_bookings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_bookings" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_bookings" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
ALTER TABLE "package_entitlements" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "package_entitlements" FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "package_entitlements" USING (tenant_id = hm_current_tenant()) WITH CHECK (tenant_id = hm_current_tenant());
GRANT SELECT, INSERT, UPDATE, DELETE ON "therapist_hours" TO hm_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON "spa_unavailabilities" TO hm_app;
GRANT SELECT, INSERT, UPDATE ON "package_bookings" TO hm_app;
GRANT SELECT, INSERT, UPDATE ON "package_entitlements" TO hm_app;

-- Catalogue and resources.
ALTER TABLE "spa_services" ADD CONSTRAINT "spa_services_values_check"
  CHECK (duration_min > 0 AND buffer_min >= 0 AND prep_min >= 0 AND price >= 0
         AND (preferred_therapist_gender IS NULL OR preferred_therapist_gender IN ('F', 'M')));
ALTER TABLE "therapists" ADD CONSTRAINT "therapists_gender_check" CHECK (gender IS NULL OR gender IN ('F', 'M'));
ALTER TABLE "therapist_hours" ADD CONSTRAINT "therapist_hours_values_check"
  CHECK (weekday BETWEEN 0 AND 6 AND start_min >= 0 AND end_min <= 1440 AND end_min > start_min);
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_period_check" CHECK (end_at > start_at);
ALTER TABLE "spa_unavailabilities" ADD CONSTRAINT "spa_unavailabilities_kind_check"
  CHECK ((kind = 'ABSENCE' AND therapist_id IS NOT NULL AND treatment_room_id IS NULL)
      OR (kind = 'MAINTENANCE' AND treatment_room_id IS NOT NULL AND therapist_id IS NULL)
      OR (kind = 'CLOSURE' AND therapist_id IS NULL AND treatment_room_id IS NULL));
ALTER TABLE "activities" ADD CONSTRAINT "activities_values_check"
  CHECK (price_per_person >= 0 AND capacity > 0 AND (duration_min IS NULL OR duration_min > 0)
         AND (min_age IS NULL OR min_age >= 0)
         AND (category IS NULL OR category IN ('EXCURSION', 'SPORT', 'KIDS_CLUB', 'CULTURE', 'WELLNESS', 'OTHER')));
ALTER TABLE "activity_bookings" ADD CONSTRAINT "activity_bookings_participants_check" CHECK (participants > 0);
ALTER TABLE "activity_bookings" ADD CONSTRAINT "activity_bookings_settlement_check"
  CHECK (settlement IS NULL OR settlement IN ('ROOM', 'PAID', 'PACKAGE', 'NONE'));
ALTER TABLE "package_components" ADD CONSTRAINT "package_components_values_check"
  CHECK (qty > 0 AND revenue_share >= 0 AND revenue_share <= 1);
ALTER TABLE "packages" ADD CONSTRAINT "packages_values_check"
  CHECK (price >= 0 AND (valid_to IS NULL OR valid_from IS NULL OR valid_to >= valid_from));
ALTER TABLE "package_bookings" ADD CONSTRAINT "package_bookings_values_check"
  CHECK (price >= 0 AND departure > arrival AND status IN ('BOOKED', 'CANCELLED'));
ALTER TABLE "package_entitlements" ADD CONSTRAINT "package_entitlements_usage_check"
  CHECK (qty > 0 AND used >= 0 AND used <= qty AND amount >= 0);

-- Stores: a spa store (products consumed by the treatments).
ALTER TABLE "warehouses" DROP CONSTRAINT "warehouses_kind_check";
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_kind_check"
  CHECK (kind IN ('STORE', 'KITCHEN', 'BAR', 'HOUSEKEEPING', 'MAINTENANCE', 'MINIBAR', 'SPA', 'OTHER'));

-- Appointments: settlement and busy range.
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_values_check"
  CHECK (prep_min >= 0 AND buffer_min >= 0 AND (price IS NULL OR price >= 0)
         AND (fee_amount IS NULL OR fee_amount >= 0)
         AND (settlement IS NULL OR settlement IN ('ROOM', 'PAID', 'PACKAGE', 'NONE')));

-- The busy range of an appointment covers the preparation before and the cleaning after the
-- treatment; it is derived here (timestamptz +/- interval is not immutable, so it cannot be an
-- index expression) and is what the exclusion constraints compare.
CREATE OR REPLACE FUNCTION hm_appointment_block() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
BEGIN
  NEW.block_start_at := NEW.start_at - make_interval(mins => NEW.prep_min);
  NEW.block_end_at := NEW.end_at + make_interval(mins => NEW.buffer_min);
  RETURN NEW;
END
$fn$;
CREATE TRIGGER appointments_block BEFORE INSERT OR UPDATE ON "appointments" FOR EACH ROW
  EXECUTE FUNCTION hm_appointment_block();
UPDATE "appointments" SET prep_min = prep_min;

-- Anti double-booking (doc 03 §5): a therapist / a treatment room never has two overlapping
-- busy ranges among the live appointments (cancelled and no-show ones release the slot).
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_therapist_no_overlap";
ALTER TABLE "appointments" DROP CONSTRAINT "appointments_treatment_room_no_overlap";
ALTER TABLE "appointments" ADD CONSTRAINT appointments_therapist_no_overlap
  EXCLUDE USING gist (therapist_id WITH =, tstzrange(block_start_at, block_end_at, '[)') WITH &&)
  WHERE (status NOT IN ('CANCELLED', 'NO_SHOW'));
ALTER TABLE "appointments" ADD CONSTRAINT appointments_treatment_room_no_overlap
  EXCLUDE USING gist (treatment_room_id WITH =, tstzrange(block_start_at, block_end_at, '[)') WITH &&)
  WHERE (treatment_room_id IS NOT NULL AND status NOT IN ('CANCELLED', 'NO_SHOW'));

-- A finished appointment (completed, cancelled, no-show) is frozen: only its settlement can be
-- recorded, once; a settled one only accepts the reversal stamp (correction by counter-entry on
-- the folio) and a guest merge. Never deleted.
CREATE OR REPLACE FUNCTION hm_appointment_guard() RETURNS trigger
  LANGUAGE plpgsql AS $fn$
DECLARE
  settle text[] := ARRAY['guest_id', 'updated_at', 'folio_id', 'settlement', 'settled_at', 'stay_id', 'reservation_id',
                         'business_date', 'fee_amount', 'block_start_at', 'block_end_at'];
  reverse text[] := ARRAY['guest_id', 'updated_at', 'reversed_at', 'reversed_by', 'reversal_reason',
                          'block_start_at', 'block_end_at'];
BEGIN
  IF OLD.status NOT IN ('COMPLETED', 'CANCELLED', 'NO_SHOW') THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A finished appointment cannot be deleted' USING ERRCODE = 'HM001';
  END IF;
  IF OLD.settled_at IS NULL THEN
    IF (to_jsonb(NEW) - settle) IS DISTINCT FROM (to_jsonb(OLD) - settle) THEN
      RAISE EXCEPTION 'A finished appointment can only be settled' USING ERRCODE = 'HM001';
    END IF;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - reverse) IS DISTINCT FROM (to_jsonb(OLD) - reverse)
     OR (OLD.reversed_at IS NOT NULL AND NEW.reversed_at IS DISTINCT FROM OLD.reversed_at) THEN
    RAISE EXCEPTION 'A settled appointment is immutable: correct it by a reversal' USING ERRCODE = 'HM001';
  END IF;
  RETURN NEW;
END
$fn$;
CREATE TRIGGER appointments_guard BEFORE UPDATE OR DELETE ON "appointments" FOR EACH ROW
  EXECUTE FUNCTION hm_appointment_guard();

-- One live folio charge per spa / activity / package source: a replayed room charge or payment
-- can never post twice (the counter-entry has reversal_of_id set and is not concerned).
CREATE UNIQUE INDEX "folio_lines_l13_source_key" ON "folio_lines" (tenant_id, source_type, source_id)
  WHERE source_type IN ('spa_appointment', 'spa_fee', 'activity_booking', 'activity_fee', 'package_component')
    AND reversal_of_id IS NULL;
