import i18n from 'i18next';

/** English names early seeds gave to departments: they count as "not typed by the tenant". */
const LEGACY_NAMES = new Set(['Housekeeping']);

/**
 * Display name of a department: the name typed by the tenant, else a FR/EN translation by code
 * (HEB, RES, HK, SPA, ACT, MAINT).
 */
export function departmentLabel(d: { code: string; name?: string | null }): string {
  const typed = d.name?.trim();
  if (typed && !LEGACY_NAMES.has(typed)) return typed;
  return i18n.t(`common:departments.${d.code}`, { defaultValue: typed || d.code });
}
