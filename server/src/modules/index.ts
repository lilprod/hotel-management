import { coreModule } from '../core/core-module.js';
import type { ModuleDefinition } from '../core/module.js';
import { accountingModule } from './accounting/index.js';
import { analyticsModule } from './analytics/index.js';
import { auditModule } from './audit/index.js';
import { availabilityModule, planningModule } from './availability/index.js';
import { authModule } from './auth/index.js';
import {
  billingAdminModule,
  declarationsModule,
  paymentsModule,
  platformInvoicesModule,
} from './billing/index.js';
import { brandingModule, brandingPublicModule } from './branding/index.js';
import { catalogModule, departmentsModule } from './catalog/index.js';
import { cashierModule, exchangeRatesModule } from './cashier/index.js';
import { cityLedgerModule } from './city-ledger/index.js';
import { companiesModule } from './companies/index.js';
import { customFieldsModule } from './custom-fields/index.js';
import { businessDateModule, folioModule } from './folio/index.js';
import { frontDeskModule } from './front-desk/index.js';
import { guestsModule } from './guests/index.js';
import { housekeepingModule } from './housekeeping/index.js';
import { hrModule, tasksModule } from './hr/index.js';
import { iamModule } from './iam/index.js';
import { importsModule } from './imports/index.js';
import { installInventoryHooks, inventoryModule } from './inventory/index.js';
import { invoicingModule } from './invoicing/index.js';
import { legalModule } from './legal/index.js';
import { lookupsModule } from './lookups/index.js';
import { lostFoundModule } from './lost-found/index.js';
import { restaurantModule } from './restaurant/index.js';
import { maintenanceModule } from './maintenance/index.js';
import { messagingModule } from './messaging/index.js';
import { installLoyaltyHooks, loyaltyModule } from './loyalty/index.js';
import { nightAuditModule } from './night-audit/index.js';
import { notificationsModule } from './notifications/index.js';
import {
  impersonationModule,
  platformAuthModule,
  platformUsersModule,
} from './platform-auth/index.js';
import {
  platformAddonsModule,
  platformCouponsModule,
  platformPlansModule,
} from './platform-plans/index.js';
import { platformTenantsModule } from './platform-tenants/index.js';
import { portalAuthModule } from './portal-auth/index.js';
import {
  portalBookingsModule,
  portalContactModule,
  portalDeskModule,
  portalMeModule,
  portalSiteModule,
} from './portal/index.js';
import { onboardingModule } from './onboarding/index.js';
import { propertyModule } from './property/index.js';
import { ratesModule } from './rates/index.js';
import { groupsModule, reservationsModule } from './reservations/index.js';
import { sequencesModule } from './sequences/index.js';
import { activitiesModule, spaModule } from './spa/index.js';
import { securityModule } from './security/index.js';
import { signupModule } from './signup/index.js';
import { systemModule } from './system/index.js';
import { tenantSubscriptionModule } from './tenant-subscription/index.js';
import { waitlistModule } from './waitlist/index.js';

/** Modules loaded by the server and the worker. Business modules are appended by later lots. */
export const MODULES: readonly ModuleDefinition[] = [
  coreModule,
  systemModule,
  authModule,
  legalModule,
  iamModule,
  auditModule,
  platformAuthModule,
  platformUsersModule,
  impersonationModule,
  portalAuthModule,
  brandingModule,
  brandingPublicModule,
  propertyModule,
  ratesModule,
  catalogModule,
  departmentsModule,
  lookupsModule,
  customFieldsModule,
  sequencesModule,
  notificationsModule,
  platformPlansModule,
  platformAddonsModule,
  platformCouponsModule,
  paymentsModule,
  platformInvoicesModule,
  declarationsModule,
  billingAdminModule,
  platformTenantsModule,
  tenantSubscriptionModule,
  signupModule,
  onboardingModule,
  guestsModule,
  companiesModule,
  availabilityModule,
  planningModule,
  reservationsModule,
  waitlistModule,
  groupsModule,
  housekeepingModule,
  maintenanceModule,
  lostFoundModule,
  restaurantModule,
  folioModule,
  businessDateModule,
  cashierModule,
  exchangeRatesModule,
  invoicingModule,
  cityLedgerModule,
  frontDeskModule,
  nightAuditModule,
  loyaltyModule,
  inventoryModule,
  spaModule,
  activitiesModule,
  hrModule,
  tasksModule,
  importsModule,
  portalSiteModule,
  portalBookingsModule,
  portalContactModule,
  portalMeModule,
  portalDeskModule,
  analyticsModule,
  messagingModule,
  accountingModule,
  securityModule,
];

// Stock lot: plugs the restaurant (recipes, availability) and maintenance (parts) hooks.
installInventoryHooks();
installLoyaltyHooks();
