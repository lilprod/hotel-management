/**
 * Cell normalisers of the import assistant (docs/09: Togo): dates `JJ/MM/AAAA`, integer XOF
 * amounts (no decimals), `+228` phone numbers. Pure functions: a failure is a `Fail` with a code
 * and its parameters, translated later (never a thrown error).
 */

export interface Fail {
  ok: false;
  code: string;
  params?: Record<string, string | number>;
}
export type Parsed<T> = { ok: true; value: T } | Fail;

const ok = <T>(value: T): Parsed<T> => ({ ok: true, value });
const fail = (code: string, params?: Record<string, string | number>): Fail =>
  params ? { ok: false, code, params } : { ok: false, code };

/** Removes accents, lower-cases and collapses everything that is not a letter or digit. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** Trimmed text; the empty string is "no value". */
export const clean = (s: string | undefined | null): string => (s ?? '').replace(/\u00a0/g, ' ').trim();

const pad = (n: number) => String(n).padStart(2, '0');

function validDay(y: number, m: number, d: number): string | null {
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad(m)}-${pad(d)}`;
}

/**
 * Day as `YYYY-MM-DD`. Accepts `JJ/MM/AAAA` (also `-`, `.` or a single digit), the ISO
 * `AAAA-MM-JJ` and an ISO date-time (the time is ignored). A year on two digits is refused: it
 * would be a guess.
 */
export function parseDate(raw: string): Parsed<string> {
  const s = clean(raw);
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/.exec(s);
  if (m) {
    const v = validDay(Number(m[1]), Number(m[2]), Number(m[3]));
    return v ? ok(v) : fail('DATE_INVALID', { value: s });
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(s);
  if (m) {
    const v = validDay(Number(m[3]), Number(m[2]), Number(m[1]));
    return v ? ok(v) : fail('DATE_INVALID', { value: s });
  }
  return fail('DATE_FORMAT', { value: s });
}

/**
 * Whole amount in XOF. Spaces (also non-breaking), `.` `,` thousands separators and a currency
 * suffix (`FCFA`, `F CFA`, `XOF`, `CFA`) are accepted. A fraction is refused, unless it is made of
 * zeros only (`1250,00`): money is stored in minor units, never as a float.
 */
export function parseAmount(raw: string, opts: { allowZero?: boolean } = {}): Parsed<number> {
  let s = clean(raw).replace(/[\s\u202f]/g, '');
  s = s.replace(/(f?cfa|xof|f)$/i, '');
  if (!s) return fail('AMOUNT_INVALID', { value: clean(raw) });
  if (s.startsWith('-')) return fail('AMOUNT_NEGATIVE', { value: clean(raw) });
  let digits: string;
  if (/^\d+$/.test(s)) digits = s;
  else if (/^\d{1,3}([.,]\d{3})+$/.test(s)) digits = s.replace(/[.,]/g, '');
  else {
    const frac = /^(\d+)[.,](\d+)$/.exec(s);
    if (!frac) return fail('AMOUNT_INVALID', { value: clean(raw) });
    if (/[1-9]/.test(frac[2]!)) return fail('AMOUNT_DECIMAL', { value: clean(raw) });
    digits = frac[1]!;
  }
  const n = Number(digits);
  if (!Number.isSafeInteger(n)) return fail('AMOUNT_INVALID', { value: clean(raw) });
  if (n === 0 && !opts.allowZero) return fail('AMOUNT_ZERO', { value: clean(raw) });
  return ok(n);
}

/** Non-negative integer count (adults, floors, days...). */
export function parseCount(raw: string, min = 0, max = 1_000_000): Parsed<number> {
  const s = clean(raw);
  if (!/^\d+$/.test(s)) return fail('INTEGER_INVALID', { value: s });
  const n = Number(s);
  if (n < min || n > max) return fail('INTEGER_RANGE', { value: s, min, max });
  return ok(n);
}

/** Quantity with at most 3 decimals (stock): `12`, `2,5`, `0.250`. */
export function parseQuantity(raw: string): Parsed<number> {
  const s = clean(raw).replace(/[\s\u202f]/g, '').replace(',', '.');
  if (!/^\d+(\.\d{1,3})?$/.test(s)) return fail('QUANTITY_INVALID', { value: clean(raw) });
  return ok(Number(s));
}

/** Result of a phone normalisation: E.164 compact form (`+22890123456`). */
export function parsePhone(raw: string): Parsed<string> & { warning?: string } {
  const s = clean(raw);
  if (/[^\d\s().+-]/.test(s)) return fail('PHONE_INVALID', { value: s });
  const digits = s.replace(/\D/g, '');
  let national: string | null = null;
  let intl: string | null = null;
  if (/^\d{8}$/.test(digits)) national = digits;
  else if (/^(00)?228\d{8}$/.test(digits) && !s.startsWith('+')) national = digits.slice(-8);
  else if (s.startsWith('+228') && /^228\d{8}$/.test(digits)) national = digits.slice(-8);
  else if (s.startsWith('+') && /^\d{8,15}$/.test(digits)) intl = digits;
  else if (/^00\d{8,15}$/.test(digits)) intl = digits.slice(2);
  if (national) {
    const r: Parsed<string> & { warning?: string } = ok(`+228${national}`);
    // Togo numbers start with 2 (fixed), 7 or 9 (mobile).
    if (!/^[279]/.test(national)) r.warning = 'PHONE_PREFIX';
    return r;
  }
  if (intl) return ok(`+${intl}`);
  return fail('PHONE_INVALID', { value: s });
}

const TRUE = new Set(['1', 'oui', 'o', 'yes', 'y', 'true', 'vrai', 'x', 'ok', 'actif', 'active']);
const FALSE = new Set(['0', 'non', 'n', 'no', 'false', 'faux', 'inactif', 'inactive']);

export function parseBool(raw: string): Parsed<boolean> {
  const s = fold(raw);
  if (TRUE.has(s)) return ok(true);
  if (FALSE.has(s)) return ok(false);
  return fail('BOOLEAN_INVALID', { value: clean(raw) });
}

const GENDERS: Record<string, 'M' | 'F' | 'X'> = {
  m: 'M',
  h: 'M',
  homme: 'M',
  masculin: 'M',
  monsieur: 'M',
  mr: 'M',
  male: 'M',
  f: 'F',
  femme: 'F',
  feminin: 'F',
  madame: 'F',
  mme: 'F',
  female: 'F',
  x: 'X',
  autre: 'X',
  other: 'X',
};

export function parseGender(raw: string): Parsed<'M' | 'F' | 'X'> {
  const g = GENDERS[fold(raw)];
  return g ? ok(g) : fail('GENDER_INVALID', { value: clean(raw) });
}

const COUNTRIES: Record<string, string> = {
  togo: 'TG',
  togolais: 'TG',
  togolaise: 'TG',
  benin: 'BJ',
  beninois: 'BJ',
  beninoise: 'BJ',
  ghana: 'GH',
  ghaneen: 'GH',
  ghaneenne: 'GH',
  'cote d ivoire': 'CI',
  ivoirien: 'CI',
  ivoirienne: 'CI',
  'burkina faso': 'BF',
  burkinabe: 'BF',
  nigeria: 'NG',
  nigerian: 'NG',
  nigeriane: 'NG',
  niger: 'NE',
  nigerien: 'NE',
  senegal: 'SN',
  senegalais: 'SN',
  senegalaise: 'SN',
  mali: 'ML',
  malien: 'ML',
  malienne: 'ML',
  cameroun: 'CM',
  camerounais: 'CM',
  camerounaise: 'CM',
  gabon: 'GA',
  gabonais: 'GA',
  france: 'FR',
  francais: 'FR',
  francaise: 'FR',
  belgique: 'BE',
  belge: 'BE',
  allemagne: 'DE',
  allemand: 'DE',
  allemande: 'DE',
  'royaume uni': 'GB',
  britannique: 'GB',
  'etats unis': 'US',
  americain: 'US',
  americaine: 'US',
  canada: 'CA',
  canadien: 'CA',
  canadienne: 'CA',
  chine: 'CN',
  chinois: 'CN',
  chinoise: 'CN',
  liban: 'LB',
  libanais: 'LB',
  libanaise: 'LB',
  maroc: 'MA',
  marocain: 'MA',
  marocaine: 'MA',
};

/** ISO 3166-1 alpha-2 from a code, a country name or a nationality (small FR dictionary). */
export function parseCountry(raw: string): Parsed<string> {
  const s = clean(raw);
  if (/^[A-Za-z]{2}$/.test(s)) return ok(s.toUpperCase());
  const c = COUNTRIES[fold(s)];
  return c ? ok(c) : fail('COUNTRY_INVALID', { value: s });
}

/** List cell: values separated by `|`, `;` or `,`. */
export function parseList(raw: string, max = 20): string[] {
  return clean(raw)
    .split(/[|;,]/)
    .map((x) => x.trim())
    .filter(Boolean)
    .slice(0, max);
}

/** E-mail shape check (the Zod schema of the entity is the final judge). */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
