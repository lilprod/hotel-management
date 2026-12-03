import type { z } from 'zod';
import { conflict, num, parseDay } from '../property/common.js';
import {
  appointmentInclude,
  getAppointment,
  loadAppointment,
  lockAppointment,
  type AppointmentRow,
} from './appointments.js';
import {
  departmentTaxes,
  i18nName,
  requirePermission,
  SPA_DEPT,
  SRC,
  TX_OPTS,
  type Ctx,
  type Tx,
} from './common.js';
import { now } from './clock.js';
import { publishSpaEvent, SPA_EVENTS } from './events.js';
import type { payBody, reverseBody, roomChargeBody } from './schemas.js';
import {
  chargeToRoom,
  payNow,
  reversePostings,
  type ChargeLine,
  type SettleOps,
} from './settle.js';

/** What is due for an appointment: the treatment once completed, the fee once cancelled / no-show. */
async function linesOf(tx: Tx, a: AppointmentRow): Promise<ChargeLine[]> {
  const service = a.spaService;
  const dept = service.departmentCode ?? SPA_DEPT;
  const taxes = await departmentTaxes(tx, a.propertyId, service.taxId, 'SPA');
  const name = i18nName(service.nameI18n);
  if (a.status === 'COMPLETED') {
    if (a.packageEntitlementId || !a.price)
      throw conflict('Nothing to settle: the treatment is covered', { reason: 'NOTHING_DUE' });
    return [
      {
        type: 'SPA',
        label: `Spa — ${name}`,
        departmentCode: dept,
        qty: 1,
        gross: a.price,
        taxes,
        sourceType: SRC.appointment,
      },
    ];
  }
  if ((a.status === 'CANCELLED' || a.status === 'NO_SHOW') && a.feeAmount && a.feeAmount > 0n) {
    const what = a.status === 'NO_SHOW' ? 'Non-présentation' : 'Annulation tardive';
    return [
      {
        type: 'PENALTY',
        label: `Spa — ${what} : ${name}`,
        departmentCode: dept,
        qty: 1,
        gross: a.feeAmount,
        taxes,
        sourceType: SRC.spaFee,
      },
    ];
  }
  throw conflict('The appointment cannot be settled yet: complete it first', {
    reason: 'NOT_SETTLEABLE',
    status: a.status,
  });
}

function opsFor(ctx: Ctx, id: string): SettleOps {
  let row: AppointmentRow | null = null;
  return {
    name: 'spa.appointment',
    async lock(tx) {
      row = await lockAppointment(tx, id);
      return {
        id: row.id,
        propertyId: row.propertyId,
        guestId: row.guestId,
        currency: row.currency,
        folioId: row.folioId,
        settledAt: row.settledAt,
        stayId: row.stayId,
      };
    },
    lines: (tx) => linesOf(tx, row!),
    async setFolio(tx, folioId) {
      await tx.appointment.update({ where: { id }, data: { folioId } });
    },
    async markSettled(tx, d) {
      await tx.appointment.update({
        where: { id },
        data: {
          folioId: d.folioId,
          settlement: d.settlement,
          settledAt: now(),
          businessDate: parseDay(d.businessDate),
          ...(d.stayId ? { stayId: d.stayId } : {}),
        },
      });
    },
    changed: (tx) =>
      publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, row!.propertyId, {
        appointmentId: id,
        action: 'settled',
      }),
  };
}

/** Charge the treatment (or the fee) to the room of the in-house guest (idempotent). */
export async function chargeAppointment(
  ctx: Ctx,
  id: string,
  input: z.infer<typeof roomChargeBody>,
) {
  await loadAppointment(ctx, id);
  const r = await chargeToRoom(ctx, opsFor(ctx, id), input.stayId);
  return {
    appointment: await getAppointment(ctx, id),
    folioId: r.folioId,
    alreadyCharged: r.alreadySettled,
  };
}

/** Immediate payment through the cashier (all modes, loyalty points included). */
export async function payAppointment(ctx: Ctx, id: string, input: z.infer<typeof payBody>) {
  await loadAppointment(ctx, id);
  const r = await payNow(ctx, opsFor(ctx, id), input);
  return { appointment: await getAppointment(ctx, id), ...r };
}

/**
 * Correction of a settled appointment (folio.reverse, reason, audited): the payments and the folio
 * lines get their counter-entries; the appointment itself stays as it was, stamped as reversed.
 */
export async function reverseAppointment(ctx: Ctx, id: string, input: z.infer<typeof reverseBody>) {
  requirePermission(ctx, 'folio.reverse', 'A reversal needs folio.reverse');
  const a = await loadAppointment(ctx, id);
  if (!a.settledAt || !a.folioId || a.settlement === 'PACKAGE' || a.settlement === 'NONE')
    throw conflict('Nothing was posted for this appointment', { reason: 'NOTHING_TO_REVERSE' });
  if (a.reversedAt) return getAppointment(ctx, id);
  const out = await reversePostings(
    ctx,
    a.folioId,
    a.id,
    [SRC.appointment, SRC.spaFee],
    input.reason,
  );
  await ctx.db.$transaction(async (tx) => {
    const cur = await tx.appointment.findFirstOrThrow({
      where: { id },
      include: appointmentInclude,
    });
    if (cur.reversedAt) return;
    await tx.appointment.update({
      where: { id },
      data: { reversedAt: now(), reversedBy: ctx.actorId, reversalReason: input.reason },
    });
    await publishSpaEvent(tx, SPA_EVENTS.appointmentChanged, cur.propertyId, {
      appointmentId: id,
      action: 'reversed',
    });
  }, TX_OPTS);
  await ctx.audit({
    action: 'spa.appointment.reverse',
    entity: 'appointment',
    entityId: id,
    after: { reason: input.reason, reversedLines: out.reversed, amount: num(a.price ?? 0n) },
  });
  return getAppointment(ctx, id);
}
