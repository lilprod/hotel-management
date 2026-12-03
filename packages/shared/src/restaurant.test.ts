import { describe, expect, it } from 'vitest';
import { hasPermission, SYSTEM_ROLE_PERMISSIONS } from './permissions.js';
import { ALLERGENS, allergyConflicts, matchAllergens } from './restaurant.js';

describe('allergy matching (EX-44)', () => {
  it('lists the 14 regulated allergens', () => {
    expect(ALLERGENS).toHaveLength(14);
  });

  it('maps free-text allergies in French and English', () => {
    expect(matchAllergens(['Arachides'])).toEqual(['PEANUTS']);
    expect(matchAllergens(['lactose', 'Œufs'])).toEqual(expect.arrayContaining(['MILK', 'EGGS']));
    expect(matchAllergens(['peanut allergy'])).toEqual(['PEANUTS']);
    expect(matchAllergens(['fruits de mer'])).toEqual(
      expect.arrayContaining(['CRUSTACEANS', 'MOLLUSCS']),
    );
    expect(matchAllergens(['SESAME'])).toEqual(['SESAME']);
    expect(matchAllergens(['poussière'])).toEqual([]);
  });

  it('flags only the allergens carried by the item', () => {
    expect(allergyConflicts(['arachides', 'gluten'], ['PEANUTS', 'FISH'])).toEqual([
      { allergen: 'PEANUTS', allergy: 'arachides' },
    ]);
    expect(allergyConflicts([], ['PEANUTS'])).toEqual([]);
  });
});

describe('restaurant roles', () => {
  it('discount and comp are dedicated permissions, not granted by orders.*', () => {
    const staff = SYSTEM_ROLE_PERMISSIONS.RESTAURANT_STAFF;
    expect(hasPermission(staff, 'restaurant.orders.create')).toBe(true);
    expect(hasPermission(staff, 'restaurant.discounts.apply')).toBe(false);
    expect(hasPermission(staff, 'restaurant.comps.apply')).toBe(false);
    expect(hasPermission(staff, 'pos.void')).toBe(false);
    expect(hasPermission(SYSTEM_ROLE_PERMISSIONS.MANAGER, 'restaurant.discounts.apply')).toBe(true);
  });
});
