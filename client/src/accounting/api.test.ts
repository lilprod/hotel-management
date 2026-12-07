import { describe, expect, it } from 'vitest';

import { monthText, previousMonth } from './api';

describe('accounting helpers', () => {
  it('gives the month before a business date, across the year', () => {
    expect(previousMonth('2026-12-07')).toBe('2026-11');
    expect(previousMonth('2027-01-01')).toBe('2026-12');
  });

  it('names a month in the interface language', () => {
    expect(monthText('2026-11', 'fr')).toBe('Novembre 2026');
    expect(monthText('2026-11', 'en')).toBe('November 2026');
  });
});
