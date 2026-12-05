import { describe, expect, it } from 'vitest';
import { dayText, rangeText } from './format';

describe('dayText', () => {
  it('formats business dates by locale and keeps anything else', () => {
    expect(dayText('2026-12-05', 'fr')).toBe('5 déc. 2026');
    expect(dayText('2026-12-05', 'fr', 'short')).toBe('05/12/2026');
    expect(dayText('2026-12-05', 'en-GB', 'short')).toBe('05/12/2026');
    expect(dayText(null, 'fr')).toBe('—');
    expect(dayText('Total', 'fr')).toBe('Total');
    expect(rangeText('2026-12-01', '2026-12-05', 'fr')).toBe('1 déc. 2026 → 5 déc. 2026');
  });
});
