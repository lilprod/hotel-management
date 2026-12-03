/**
 * Treatment history (OP-64): therapist notes and contra-indications per client. Restricted:
 * reading needs `spa.records.read` (sensitive, every read is audited), writing `spa.records.write`.
 */
import type { z } from 'zod';
import { assertPropertyAccess, conflict, must } from '../property/common.js';
import { loadAppointment } from './appointments.js';
import { i18nName, iso, type Ctx } from './common.js';
import type { recordBody, recordsQuery } from './schemas.js';

export async function guestRecords(ctx: Ctx, q: z.infer<typeof recordsQuery>) {
  const g = must(
    await ctx.db.guest.findFirst({
      where: { id: q.guestId },
      select: { id: true, firstName: true, lastName: true },
    }),
    'Guest',
  );
  const rows = await ctx.db.treatmentRecord.findMany({
    where: { guestId: g.id },
    include: {
      appointment: {
        select: {
          id: true,
          propertyId: true,
          startAt: true,
          status: true,
          spaService: { select: { nameI18n: true } },
          therapist: { select: { employee: { select: { firstName: true, lastName: true } } } },
        },
      },
    },
    orderBy: { createdAt: 'desc' },
    take: 200,
  });
  const visible = rows.filter((r) => {
    try {
      assertPropertyAccess(ctx, r.appointment.propertyId);
      return true;
    } catch {
      return false;
    }
  });
  await ctx.audit({
    action: 'spa.records.read',
    entity: 'guest',
    entityId: g.id,
    after: { records: visible.length },
  });
  return {
    guest: { id: g.id, name: `${g.firstName} ${g.lastName}`.trim() },
    items: visible.map((r) => ({
      id: r.id,
      appointmentId: r.appointmentId,
      date: r.appointment.startAt.toISOString(),
      serviceName: i18nName(r.appointment.spaService.nameI18n),
      therapistName:
        `${r.appointment.therapist.employee.firstName} ${r.appointment.therapist.employee.lastName}`.trim(),
      therapistNotes: r.therapistNotes,
      contraindications: r.contraindications,
      updatedAt: iso(r.updatedAt),
    })),
  };
}

/** Notes of an appointment in progress or completed (one record per appointment). */
export async function saveRecord(
  ctx: Ctx,
  appointmentId: string,
  input: z.infer<typeof recordBody>,
) {
  const a = await loadAppointment(ctx, appointmentId);
  if (a.status !== 'IN_PROGRESS' && a.status !== 'COMPLETED')
    throw conflict('Notes are taken during or after the treatment', { reason: 'NOT_STARTED' });
  const existing = await ctx.db.treatmentRecord.findFirst({ where: { appointmentId } });
  const data = {
    ...(input.therapistNotes !== undefined ? { therapistNotes: input.therapistNotes } : {}),
    ...(input.contraindications !== undefined
      ? { contraindications: input.contraindications }
      : {}),
  };
  const r = existing
    ? await ctx.db.treatmentRecord.update({ where: { id: existing.id }, data })
    : await ctx.db.treatmentRecord.create({
        data: {
          tenantId: ctx.tenantId,
          appointmentId,
          guestId: a.guestId,
          therapistId: a.therapistId,
          createdBy: ctx.actorId,
          ...data,
        },
      });
  // Content is not copied into the audit trail (health data): only who wrote and when.
  await ctx.audit({
    action: existing ? 'spa.records.update' : 'spa.records.create',
    entity: 'treatment_record',
    entityId: r.id,
    after: { appointmentId, guestId: a.guestId, fields: Object.keys(data) },
  });
  return { id: r.id, appointmentId, saved: true };
}
