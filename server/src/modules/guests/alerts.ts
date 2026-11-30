import type { TransactionClient } from '@hm/database';
import { ALLERGY_PREFERENCE_KEY, allergyList, type GuestAlerts } from '@hm/shared';

type AlertsDb = Pick<TransactionClient, 'guest' | 'guestPreference'>;

/** The tenant client seen as a transaction client (same models; the extension is transparent). */
export const asTx = (db: unknown): TransactionClient => db as TransactionClient;

export interface GuestAlertInfo extends GuestAlerts {
  guestId: string;
  blacklistReason: string | null;
}

/**
 * Alerts of several guests in two queries (EX-44 allergies, EX-45 blacklist, VIP): used by the
 * arrivals lists and the check-in so a list never costs one query per row.
 */
export async function loadAlerts(
  db: AlertsDb,
  guestIds: readonly string[],
): Promise<Map<string, GuestAlertInfo>> {
  const ids = [...new Set(guestIds)];
  const out = new Map<string, GuestAlertInfo>();
  if (!ids.length) return out;
  const [guests, prefs] = await Promise.all([
    db.guest.findMany({
      where: { id: { in: ids } },
      select: { id: true, isBlacklisted: true, vip: true, blacklistReason: true },
    }),
    db.guestPreference.findMany({
      where: { guestId: { in: ids }, key: ALLERGY_PREFERENCE_KEY },
      select: { guestId: true, value: true },
    }),
  ]);
  const allergies = new Map(prefs.map((p) => [p.guestId, allergyList(p.value)]));
  for (const g of guests)
    out.set(g.id, {
      guestId: g.id,
      blacklisted: g.isBlacklisted,
      vip: g.vip,
      allergies: allergies.get(g.id) ?? [],
      blacklistReason: g.blacklistReason,
    });
  return out;
}

export const NO_ALERTS: GuestAlerts = { blacklisted: false, vip: false, allergies: [] };

export const alertsOf = (info: GuestAlertInfo | undefined): GuestAlerts =>
  info ? { blacklisted: info.blacklisted, vip: info.vip, allergies: info.allergies } : NO_ALERTS;
