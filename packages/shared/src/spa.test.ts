import { describe, expect, it } from 'vitest';

import {
  hhmmToMinutes,
  minutesToHhmm,
  PACKAGE_COMPONENT_DEPARTMENT,
  shareToUnits,
  splitByWeights,
} from './spa.js';

describe('spa shared helpers', () => {
  it('splits an amount by weights without losing a franc', () => {
    expect(splitByWeights(100_000, [6000, 4000])).toEqual([60_000, 40_000]);
    const parts = splitByWeights(100, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(100);
    expect(parts).toEqual([34, 33, 33]);
    expect(splitByWeights(10, [0, 0])).toEqual([5, 5]);
    expect(splitByWeights(0, [3, 7])).toEqual([0, 0]);
    expect(() => splitByWeights(-1, [1])).toThrow();
  });

  it('reads 4-decimal shares as integer units', () => {
    expect(shareToUnits('0.2500')).toBe(2500);
    expect(shareToUnits('1')).toBe(10_000);
    expect(shareToUnits(0.75)).toBe(7500);
    expect(() => shareToUnits('abc')).toThrow();
  });

  it('converts times of day and maps package components to departments', () => {
    expect(hhmmToMinutes('09:30')).toBe(570);
    expect(minutesToHhmm(570)).toBe('09:30');
    expect(() => hhmmToMinutes('9h')).toThrow();
    expect(PACKAGE_COMPONENT_DEPARTMENT.SPA).toBe('SPA');
    expect(PACKAGE_COMPONENT_DEPARTMENT.ROOM_NIGHT).toBe('ROOM');
  });
});
