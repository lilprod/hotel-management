/**
 * Permission catalog `module.action[.scope]` (doc 05 §2).
 * Wildcards: `*` (all), `module.*` (whole module), `module.sub.*`.
 */
export const PERMISSION_CATALOG = {
  lodging: ['read', 'manage', 'rates.manage', 'blocks.manage'],
  reservations: ['read', 'create', 'update', 'cancel', 'assign', 'export'],
  front_desk: [
    'read',
    'check_in',
    'check_out',
    'move',
    'police_form',
    'override_dirty',
    'checkout_with_balance',
  ],
  waitlist: ['read', 'manage'],
  folio: ['read', 'post', 'pay', 'charge_room', 'discount', 'reverse'],
  pos: ['pay', 'void'],
  cash: ['read', 'session', 'close', 'close_with_variance', 'movements'],
  invoices: ['read', 'issue', 'credit_note', 'export'],
  night_audit: ['read', 'run'],
  guests: ['read', 'create', 'update', 'merge', 'export', 'anonymize'],
  groups: ['read', 'manage'],
  city_ledger: ['read', 'manage'],
  loyalty: ['read', 'manage', 'adjust'],
  // L15: customer portal queues (portal bookings, declared deposits, requests, erasure).
  portal: ['read', 'manage'],
  hr: [
    'read',
    'manage',
    'schedules.manage',
    'timeclock.read',
    'timeclock.edit',
    'leaves.manage',
    // L10: salary / identity number of the employee file (audited reads).
    'sensitive.read',
    // L10: self-service of any employee linked to an account (own clock, planning, leaves).
    'self',
    // L10: shared timeclock tablet (PIN punches of other employees).
    'timeclock.kiosk',
  ],
  tasks: ['read', 'create', 'update', 'update_own', 'assign'],
  messaging: ['read', 'send', 'manage'],
  restaurant: [
    'orders.read',
    'orders.create',
    'orders.update',
    'orders.void',
    'tables.manage',
    'reservations.manage',
    'menu.manage',
    // L11: dedicated, audited permissions (not covered by the `orders.*` wildcard).
    'outlets.manage',
    'discounts.apply',
    'comps.apply',
    'reports.read',
  ],
  spa: [
    'appointments.read',
    'appointments.manage',
    'records.read',
    'records.write',
    'services.manage',
    // L13: packages (OP-63) and spa / activity reports.
    'packages.manage',
    'reports.read',
  ],
  activities: ['read', 'manage', 'bookings.manage', 'reports.read'],
  inventory: ['read', 'manage', 'consume', 'adjust', 'purchase_orders.manage'],
  assets: ['read', 'manage'],
  maintenance: ['read', 'create', 'update', 'assign', 'preventive.manage'],
  housekeeping: ['read', 'update', 'assign', 'inspect'],
  lost_found: ['read', 'declare', 'manage'],
  // L16: dashboards and reports. `analytics.read` = TO / ADR / RevPAR and base reports,
  // `analytics.advanced` = department KPIs and forecasts (plan feature `analytics.advanced`),
  // `analytics.staff` = individual staff performance (restricted, audited).
  analytics: ['read', 'advanced', 'staff'],
  // `reports.export` = CSV / Excel / PDF exports, `reports.schedule` = scheduled e-mailing.
  reports: ['read', 'export', 'schedule'],
  exports: ['read', 'create'],
  branding: ['read', 'manage'],
  security: ['read', 'manage'],
  users: ['read', 'manage'],
  roles: ['read', 'manage'],
  billing: ['read', 'manage'],
  settings: ['read', 'manage'],
  // Read-only product catalogue (product picker when posting a charge).
  catalog: ['read'],
  imports: ['read', 'run'],
  // L22a: `configure` = chart of accounts and mappings, `export` = SYSCOHADA journals (plan feature
  // `accounting_export`), `close` = monthly closing (every plan), `reopen` = sensitive, audited.
  // `manage` is kept for existing custom roles and is equivalent to `configure`.
  accounting: ['read', 'manage', 'export', 'configure', 'close', 'reopen'],
  audit: ['read', 'export'],
  integrations: ['read', 'manage'],
} as const satisfies Record<string, readonly string[]>;

export type PermissionModule = keyof typeof PERMISSION_CATALOG;

export type Permission = {
  [M in PermissionModule]: `${M}.${(typeof PERMISSION_CATALOG)[M][number]}`;
}[PermissionModule];

export const ALL_PERMISSIONS: readonly Permission[] = (
  Object.entries(PERMISSION_CATALOG) as [string, readonly string[]][]
).flatMap(([m, actions]) => actions.map((a) => `${m}.${a}` as Permission));

/**
 * Always audited, possibly 2FA-gated (doc 05 §2).
 * Doc writes `invoice.credit_note`; normalized here to the module name `invoices`.
 */
export const SENSITIVE_PERMISSIONS: readonly Permission[] = [
  'folio.discount',
  'folio.reverse',
  'invoices.credit_note',
  'cash.close_with_variance',
  'front_desk.override_dirty',
  'front_desk.checkout_with_balance',
  'pos.void',
  'restaurant.discounts.apply',
  'restaurant.comps.apply',
  'night_audit.run',
  'loyalty.adjust',
  'spa.records.read',
  'hr.timeclock.edit',
  'hr.sensitive.read',
  'users.manage',
  'security.manage',
  'billing.manage',
  'guests.export',
  'analytics.staff',
  'accounting.reopen',
];

export function isSensitivePermission(permission: string): boolean {
  return (SENSITIVE_PERMISSIONS as readonly string[]).includes(permission);
}

/**
 * Does one granted entry (possibly a wildcard) cover `required` (a concrete permission)?
 * `*` covers everything; `a.*` covers `a.<anything>` (and `a` itself).
 */
export function matchesPermission(granted: string, required: string): boolean {
  if (granted === '*' || granted === required) return true;
  if (granted.endsWith('.*')) {
    const prefix = granted.slice(0, -2);
    return required === prefix || required.startsWith(`${prefix}.`);
  }
  return false;
}

export function hasPermission(granted: Iterable<string>, required: string): boolean {
  for (const g of granted) if (matchesPermission(g, required)) return true;
  return false;
}

export function hasAllPermissions(granted: Iterable<string>, required: readonly string[]): boolean {
  const list = [...granted];
  return required.every((r) => hasPermission(list, r));
}

export const SYSTEM_ROLE_KEYS = [
  'OWNER',
  'ADMIN',
  'MANAGER',
  'FRONT_DESK',
  'HOUSEKEEPING',
  'RESTAURANT_STAFF',
  'SPA_STAFF',
  'MAINTENANCE',
  'CASHIER',
  'ACCOUNTANT',
] as const;
export type SystemRoleKey = (typeof SYSTEM_ROLE_KEYS)[number];

const OPERATIONAL_MODULES: readonly PermissionModule[] = [
  'lodging',
  'reservations',
  'front_desk',
  'waitlist',
  'folio',
  'pos',
  'cash',
  'invoices',
  'night_audit',
  'guests',
  'groups',
  'city_ledger',
  'loyalty',
  'portal',
  'analytics',
  'hr',
  'tasks',
  'messaging',
  'restaurant',
  'spa',
  'activities',
  'inventory',
  'assets',
  'maintenance',
  'housekeeping',
  'lost_found',
  'catalog',
];

const ADMIN_MODULES: readonly PermissionModule[] = [
  ...OPERATIONAL_MODULES,
  'reports',
  'exports',
  'branding',
  'security',
  'users',
  'roles',
  'settings',
  'imports',
  'accounting',
  'audit',
  'integrations',
];

/** System roles → permissions (doc 05 §2). Admin = everything except `billing.*` (subscription). */
export const SYSTEM_ROLE_PERMISSIONS: Record<SystemRoleKey, readonly string[]> = {
  OWNER: ['*'],
  ADMIN: ADMIN_MODULES.map((m) => `${m}.*`),
  MANAGER: [
    ...OPERATIONAL_MODULES.map((m) => `${m}.*`),
    'reports.*',
    'exports.*',
    'users.read',
    'settings.read',
    'audit.read',
    // L22a: the accounting entries and closings are visible, not configured nor exported.
    'accounting.read',
    // L21: data import (read the history, run an import); never Front Desk.
    'imports.*',
  ],
  FRONT_DESK: [
    'reservations.*',
    'front_desk.read',
    'front_desk.check_in',
    'front_desk.check_out',
    'front_desk.move',
    'front_desk.police_form',
    'guests.read',
    'guests.create',
    'guests.update',
    'folio.post',
    'folio.pay',
    'catalog.read',
    'cash.session',
    'waitlist.*',
    'housekeeping.read',
    'lost_found.*',
    // L9b: the loyalty tab of the guest file (balance, tier, history).
    'loyalty.read',
    // L15: portal queues of the reception (bookings, declared deposits, guest requests).
    'portal.read',
    'portal.manage',
    // L16: base dashboard (TO / ADR / RevPAR, arrivals and departures); no staff performance.
    'analytics.read',
    // L10: every operational employee clocks in, reads the planning and their own tasks.
    'hr.self',
    'tasks.read',
    'tasks.update_own',
    // L10b: internal messaging and notification centre.
    'messaging.read',
    'messaging.send',
    // L10: the front desk runs the shared timeclock tablet.
    'hr.timeclock.kiosk',
  ],
  HOUSEKEEPING: [
    'housekeeping.*',
    'maintenance.create',
    'hr.self',
    'tasks.read',
    'tasks.update_own',
    // L10b: internal messaging and notification centre.
    'messaging.read',
    'messaging.send',
    'inventory.consume',
    'lost_found.read',
    'lost_found.declare',
  ],
  RESTAURANT_STAFF: [
    'restaurant.orders.*',
    'restaurant.tables.*',
    'restaurant.reservations.*',
    'folio.charge_room',
    'pos.pay',
    // L11: an immediate settlement takes cash on the user's own session.
    'cash.session',
    'catalog.read',
    'hr.self',
    'tasks.read',
    'tasks.update_own',
    // L10b: internal messaging and notification centre.
    'messaging.read',
    'messaging.send',
  ],
  SPA_STAFF: [
    'spa.appointments.*',
    'spa.records.read',
    'spa.records.write',
    'folio.charge_room',
    'catalog.read',
    // L13: walk-in clients (profile, allergies), immediate payment, activity desk.
    'guests.read',
    'guests.create',
    'pos.pay',
    'cash.session',
    'activities.read',
    'activities.bookings.manage',
    'hr.self',
    'tasks.read',
    'tasks.update_own',
    // L10b: internal messaging and notification centre.
    'messaging.read',
    'messaging.send',
  ],
  MAINTENANCE: [
    'maintenance.*',
    'assets.read',
    'inventory.consume',
    'hr.self',
    'tasks.read',
    'tasks.update_own',
    // L10b: internal messaging and notification centre.
    'messaging.read',
    'messaging.send',
  ],
  CASHIER: ['folio.pay', 'cash.*', 'catalog.read', 'messaging.read', 'messaging.send'],
  // L9b: loyalty.read for the outstanding points / liability report.
  ACCOUNTANT: [
    'reports.*',
    'analytics.read',
    'analytics.advanced',
    'invoices.read',
    'city_ledger.*',
    'exports.*',
    'loyalty.read',
    'messaging.read',
    'messaging.send',
    // L22a: chart of accounts, mappings, journal exports and monthly closing; no reopening.
    'accounting.read',
    'accounting.configure',
    'accounting.export',
    'accounting.close',
  ],
};
