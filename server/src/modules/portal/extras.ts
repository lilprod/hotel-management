import type { FolioTaxSpec } from '../folio/tax-math.js';
import {
  ensureRoomFolio,
  finishPosting,
  insertCharge,
  lineGroup,
  taxSpecs,
  writeReversal,
} from '../folio/service.js';
import { assertOpen, lineInclude, loadProperty, lockFolio } from '../folio/repository.js';
import type { RCtx } from '../reservations/context.js';
import type { Tx } from '../folio/repository.js';
import { pick, type Locale } from './site.js';

/**
 * Optional services of the booking path (setting `portal.booking_extras`). A service with a
 * catalogue price (`price`, TTC, integer in the property currency) is priced by the server in the
 * quote (same total as the TTC / deposit base), stored on the reservation and posted on the stay
 * folio when the reservation is confirmed. A service without a price is not offered.
 */
export type ExtraUnit = 'STAY' | 'PERSON' | 'NIGHT' | 'PERSON_NIGHT';

export interface ExtraDef {
  code: string;
  label: Partial<Record<'fr' | 'en', string>>;
  price?: number | undefined;
  unit?: ExtraUnit | undefined;
  departmentCode?: string | undefined;
}

export interface PricedExtra {
  code: string;
  label: string;
  unit: ExtraUnit;
  qty: number;
  unitPrice: number;
  amount: number;
  departmentCode: string;
}

/** What is stored on the reservation (`custom_fields.portalExtras`). */
export interface StoredExtra extends PricedExtra {
  postedAt?: string | undefined;
}

export const isOffered = (d: ExtraDef): d is ExtraDef & { price: number } =>
  typeof d.price === 'number' && d.price > 0;

/** Quantity billed for a unit: per stay, per person, per night or per person and night. */
export function extraQty(unit: ExtraUnit, nights: number, persons: number): number {
  if (unit === 'PERSON') return persons;
  if (unit === 'NIGHT') return nights;
  if (unit === 'PERSON_NIGHT') return persons * nights;
  return 1;
}

/** Prices the selected codes (offered services only); amounts are integers, no float. */
export function priceExtras(
  defs: readonly ExtraDef[],
  codes: readonly string[],
  stay: { nights: number; persons: number },
  locale: Locale,
): { items: PricedExtra[]; total: number } | { unknown: string } {
  const items: PricedExtra[] = [];
  for (const code of [...new Set(codes)]) {
    const d = defs.find((x) => x.code === code);
    if (!d || !isOffered(d)) return { unknown: code };
    const unit = d.unit ?? 'STAY';
    const qty = extraQty(unit, stay.nights, stay.persons);
    items.push({
      code,
      label: pick(d.label, locale, code),
      unit,
      qty,
      unitPrice: d.price,
      amount: d.price * qty,
      departmentCode: d.departmentCode ?? 'EXTRA',
    });
  }
  return { items, total: items.reduce((s, x) => s + x.amount, 0) };
}

export function storedExtras(customFields: unknown): StoredExtra[] {
  const v = (customFields as { portalExtras?: unknown } | null | undefined)?.portalExtras;
  return Array.isArray(v) ? (v as StoredExtra[]) : [];
}

export const storedExtrasTotal = (customFields: unknown): number =>
  storedExtras(customFields).reduce((s, x) => s + x.amount, 0);

/**
 * Posts the services of a confirmed portal reservation on its stay folio, once (the line is
 * dated on the arrival day; the amount is the quoted TTC). Idempotent: posted services carry
 * their `postedAt` and are skipped. Taxes: the inclusive percentage taxes of the property, so the
 * line total stays the quoted amount.
 */
export async function postPortalExtras(ctx: RCtx, tx: Tx, reservationId: string) {
  const r = await tx.reservation.findFirst({
    where: { id: reservationId },
    select: {
      id: true,
      propertyId: true,
      arrival: true,
      customFields: true,
      reservationRooms: { select: { id: true, status: true }, orderBy: { createdAt: 'asc' } },
    },
  });
  if (!r) return 0;
  const extras = storedExtras(r.customFields);
  const todo = extras.filter((x) => !x.postedAt);
  const room = r.reservationRooms.find((x) => x.status !== 'CANCELLED' && x.status !== 'NO_SHOW');
  if (!todo.length || !room) return 0;
  const folio0 = await ensureRoomFolio(ctx, tx, room.id);
  const folio = await lockFolio(tx, folio0.id);
  assertOpen(folio);
  const all = (await taxSpecs(tx, { propertyId: r.propertyId, type: 'PERCENT' })).specs;
  const specs: FolioTaxSpec[] = all.filter((t) => t.inclusive);
  const day = r.arrival.toISOString().slice(0, 10);
  const at = new Date().toISOString();
  for (const x of todo) {
    await insertCharge(ctx, tx, folio, {
      type: 'EXTRA',
      label: x.label.slice(0, 250),
      departmentCode: x.departmentCode,
      qtyMilli: BigInt(x.qty) * 1000n,
      gross: BigInt(x.amount),
      taxes: specs,
      sourceType: 'portal_extra',
      sourceId: r.id,
      businessDate: day,
    });
  }
  await finishPosting(ctx, tx, folio, 'line_posted', { portalExtras: todo.length });
  await tx.reservation.update({
    where: { id: r.id },
    data: {
      customFields: {
        ...(r.customFields as Record<string, unknown>),
        portalExtras: extras.map((x) => (x.postedAt ? x : { ...x, postedAt: at })),
      } as never,
    },
  });
  return todo.length;
}

/**
 * Reverses the portal services posted on the folio of a reservation that is cancelled or marked
 * no-show (the guest never got them; the cancellation / no-show penalty is the only charge kept).
 * Contre-passation only (immutable folio): every live `portal_extra` line and its tax/discount
 * lines get a reversal dated on the current business day. Idempotent (already reversed lines are
 * skipped). Runs in the caller's transaction.
 */
export async function reversePortalExtras(
  ctx: RCtx,
  tx: Tx,
  reservationId: string,
  reason: string,
) {
  const lines = await tx.folioLine.findMany({
    where: {
      sourceType: 'portal_extra',
      sourceId: reservationId,
      reversalOfId: null,
      reversal: { is: null },
    },
    include: lineInclude,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  let reversed = 0;
  for (const folioId of [...new Set(lines.map((l) => l.folioId))]) {
    const folio = await lockFolio(tx, folioId);
    assertOpen(folio);
    const prop = await loadProperty(tx, folio.propertyId);
    for (const l of lines.filter((x) => x.folioId === folioId)) {
      const group = await lineGroup(tx, folio.id, l);
      await writeReversal(
        ctx,
        tx,
        folio,
        group,
        `Contre-passation (${reason}) : `,
        prop.businessDate,
        reason,
      );
      reversed += 1;
    }
    await finishPosting(ctx, tx, folio, 'line_reversed', { portalExtrasReversed: reversed });
  }
  return reversed;
}
