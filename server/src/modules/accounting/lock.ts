import type { TransactionClient } from '@hm/database';
import { AppError } from '../../lib/errors.js';

/**
 * Monthly closing lock (L22a, EX-55): no folio line, payment or invoice may be dated in a closed
 * period. The SQL trigger `hm_period_lock_guard` is the backstop; this check gives the RFC 7807
 * answer (409, reason PERIOD_CLOSED). Corrections go to the next open period (reversal or credit
 * note dated in the open business day).
 */
export async function isPeriodLocked(
  db: Pick<TransactionClient, '$queryRaw'>,
  propertyId: string,
  day: string,
): Promise<boolean> {
  const [row] = await db.$queryRaw<{ locked: boolean }[]>`
    SELECT hm_period_locked(${propertyId}::uuid, ${day}::date) AS locked`;
  return !!row?.locked;
}

export function periodClosed(day: string): AppError {
  return new AppError('CONFLICT', undefined, {
    detail: `The accounting period of ${day} is closed: post the correction in the open period`,
    meta: { reason: 'PERIOD_CLOSED', date: day, period: day.slice(0, 7) },
  });
}

export async function assertPeriodOpen(
  db: Pick<TransactionClient, '$queryRaw'>,
  propertyId: string,
  day: string,
): Promise<void> {
  if (await isPeriodLocked(db, propertyId, day)) throw periodClosed(day);
}
