/**
 * Package rights (OP-63): each spa / activity component of a booked package gives `qty` rights.
 * An appointment or an activity booking consumes one right (counter locked `FOR UPDATE`, never
 * above `qty` — also a CHECK in the database); cancelling it gives the right back.
 */
import { conflict, must } from '../property/common.js';
import type { Tx } from './common.js';

export async function lockEntitlement(tx: Tx, id: string) {
  await tx.$queryRaw`SELECT id FROM package_entitlements WHERE id = ${id}::uuid FOR UPDATE`;
  return must(
    await tx.packageEntitlement.findFirst({
      where: { id },
      include: { packageBooking: { select: { status: true, guestId: true, propertyId: true } } },
    }),
    'Package right',
  );
}

export async function consumeEntitlement(
  tx: Tx,
  id: string,
  expect: { type: 'SPA' | 'ACTIVITY'; refId: string; guestId: string; units?: number },
) {
  const e = await lockEntitlement(tx, id);
  const units = expect.units ?? 1;
  if (e.packageBooking.status !== 'BOOKED')
    throw conflict('The package was cancelled', { reason: 'PACKAGE_CANCELLED' });
  if (e.type !== expect.type || (e.refId && e.refId !== expect.refId))
    throw conflict('This package right covers another service', { reason: 'ENTITLEMENT_MISMATCH' });
  if (e.packageBooking.guestId !== expect.guestId)
    throw conflict('This package belongs to another client', { reason: 'ENTITLEMENT_OTHER_GUEST' });
  if (e.used + units > e.qty)
    throw conflict('Every right of this package was used', {
      reason: 'ENTITLEMENT_USED_UP',
      qty: e.qty,
      used: e.used,
    });
  await tx.packageEntitlement.update({ where: { id }, data: { used: { increment: units } } });
  return e;
}

export async function releaseEntitlement(tx: Tx, id: string, units = 1) {
  const e = await lockEntitlement(tx, id);
  await tx.packageEntitlement.update({
    where: { id },
    data: { used: Math.max(0, e.used - units) },
  });
}
