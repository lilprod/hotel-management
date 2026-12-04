/**
 * Calendar days (`YYYY-MM-DD`) are shown as is (no time zone shift); timestamps in the viewer's
 * time zone. FR: « 10 janv. 2027 », EN: « Jan 10, 2027 ».
 */
export function shortDate(iso: string, locale: string): string {
  const day = iso.length === 10;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium',
    ...(day ? { timeZone: 'UTC' } : {}),
  }).format(new Date(iso));
}

/** `2027-01-10` to `10/01/2027` (day first in both languages: no US ambiguity). */
export function isoToInput(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
}

/** `10/01/2027` (`.`, `-` or spaces also accepted) to `2027-01-10`, or `''` when not a real day. */
export function inputToIso(text: string): string {
  const m = /^(\d{1,2})[/. -](\d{1,2})[/. -](\d{4})$/.exec(text.trim());
  if (!m) return '';
  const d = Number(m[1]);
  const mo = Number(m[2]);
  const y = Number(m[3]);
  const date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d)
    return '';
  return date.toISOString().slice(0, 10);
}
