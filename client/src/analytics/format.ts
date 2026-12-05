import { formatMoney } from '../pages/settings/util';

/** Basis points -> "42,37 %" (French) or "42.37%" (English); integer maths, no float drift. */
export function bpText(bp: number | null | undefined, lang: string, digits = 1): string {
  if (bp === null || bp === undefined) return '—';
  const sign = bp < 0 ? '-' : '';
  const a = Math.abs(bp);
  const whole = Math.trunc(a / 100);
  const frac = String(a % 100).padStart(2, '0').slice(0, digits);
  const sep = lang.startsWith('fr') ? ',' : '.';
  const num = digits > 0 ? `${whole}${sep}${frac}` : String(whole);
  return lang.startsWith('fr') ? `${sign}${num} %` : `${sign}${num}%`;
}

/** Variation in basis points (+12,5 %); null when the base is zero. */
export function variationText(bp: number | null | undefined, lang: string): string {
  if (bp === null || bp === undefined) return '—';
  return `${bp > 0 ? '+' : ''}${bpText(bp, lang)}`;
}

/** Points of occupancy ("+3,2 pt"). */
export function pointsText(bp: number, lang: string): string {
  const sep = lang.startsWith('fr') ? ',' : '.';
  const sign = bp > 0 ? '+' : bp < 0 ? '-' : '';
  const a = Math.abs(bp);
  return `${sign}${Math.trunc(a / 100)}${sep}${String(Math.round((a % 100) / 10))} pt`;
}

export const money = (n: number | null | undefined, currency = 'XOF') =>
  n === null || n === undefined ? '—' : formatMoney(n, currency);

/** Minutes -> "2 h 05" / "35 min". */
export function durationText(min: number | null | undefined): string {
  if (min === null || min === undefined) return '—';
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
}

/** Compact amount for chart axes: 1,2 M / 350 k. */
export function compact(n: number, lang: string): string {
  const abs = Math.abs(n);
  const f = (v: number, u: string) =>
    `${(Math.round(v * 10) / 10).toString().replace('.', lang.startsWith('fr') ? ',' : '.')} ${u}`.trim();
  if (abs >= 1_000_000) return f(n / 1_000_000, 'M');
  if (abs >= 1_000) return f(n / 1_000, 'k');
  return String(n);
}

export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const startOfMonth = (day: string) => `${day.slice(0, 7)}-01`;

/** Locale number (thousands separator, decimal comma in French). */
export const num = (n: number, lang: string): string => new Intl.NumberFormat(lang).format(n);

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A business date for people: « 5 déc. 2026 » (`medium`) or « 05/12/2026 » (`short`, table cells).
 * Anything that is not a plain ISO date is returned unchanged.
 */
export function dayText(iso: string | null | undefined, lang: string, style: 'medium' | 'short' = 'medium'): string {
  if (!iso) return '—';
  if (!ISO_DAY.test(iso)) return iso;
  return new Intl.DateTimeFormat(
    lang,
    style === 'short'
      ? { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' },
  ).format(new Date(`${iso}T00:00:00Z`));
}

/** « 1 déc. 2026 → 5 déc. 2026 ». */
export const rangeText = (from: string, to: string, lang: string) =>
  `${dayText(from, lang)} → ${dayText(to, lang)}`;
