import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import { errorMessages, useUiStore } from '@hm/ui';

import enAccounting from './locales/en/accounting.json';
import enActivities from './locales/en/activities.json';
import enAnalytics from './locales/en/analytics.json';
import enAuth from './locales/en/auth.json';
import enBilling from './locales/en/billing.json';
import enBranding from './locales/en/branding.json';
import enCommon from './locales/en/common.json';
import enCrm from './locales/en/crm.json';
import enFrontDesk from './locales/en/frontDesk.json';
import enImports from './locales/en/imports.json';
import enInventory from './locales/en/inventory.json';
import enLoyalty from './locales/en/loyalty.json';
import enMessages from './locales/en/messages.json';
import enNav from './locales/en/nav.json';
import enNightAudit from './locales/en/nightAudit.json';
import enReservations from './locales/en/reservations.json';
import enRestaurant from './locales/en/restaurant.json';
import enOnboarding from './locales/en/onboarding.json';
import enOperations from './locales/en/operations.json';
import enSecurity from './locales/en/security.json';
import enSpa from './locales/en/spa.json';
import enStaff from './locales/en/staff.json';
import enPortalDesk from './locales/en/portalDesk.json';
import enTasks from './locales/en/tasks.json';
import enSignup from './locales/en/signup.json';
import enSettings from './locales/en/settings.json';
import enSubscription from './locales/en/subscription.json';
import frAccounting from './locales/fr/accounting.json';
import frActivities from './locales/fr/activities.json';
import frAnalytics from './locales/fr/analytics.json';
import frAuth from './locales/fr/auth.json';
import frBilling from './locales/fr/billing.json';
import frBranding from './locales/fr/branding.json';
import frCommon from './locales/fr/common.json';
import frCrm from './locales/fr/crm.json';
import frFrontDesk from './locales/fr/frontDesk.json';
import frImports from './locales/fr/imports.json';
import frInventory from './locales/fr/inventory.json';
import frLoyalty from './locales/fr/loyalty.json';
import frMessages from './locales/fr/messages.json';
import frNav from './locales/fr/nav.json';
import frNightAudit from './locales/fr/nightAudit.json';
import frReservations from './locales/fr/reservations.json';
import frRestaurant from './locales/fr/restaurant.json';
import frOnboarding from './locales/fr/onboarding.json';
import frOperations from './locales/fr/operations.json';
import frSecurity from './locales/fr/security.json';
import frSpa from './locales/fr/spa.json';
import frStaff from './locales/fr/staff.json';
import frPortalDesk from './locales/fr/portalDesk.json';
import frTasks from './locales/fr/tasks.json';
import frSignup from './locales/fr/signup.json';
import frSettings from './locales/fr/settings.json';
import frSubscription from './locales/fr/subscription.json';

void i18n.use(initReactI18next).init({
  resources: {
    fr: {
      accounting: frAccounting,
      activities: frActivities,
      analytics: frAnalytics,
      auth: frAuth,
      billing: frBilling,
      branding: frBranding,
      common: frCommon,
      crm: frCrm,
      errors: errorMessages.fr,
      frontDesk: frFrontDesk,
      imports: frImports,
      inventory: frInventory,
      loyalty: frLoyalty,
      messages: frMessages,
      nav: frNav,
      nightAudit: frNightAudit,
      onboarding: frOnboarding,
      operations: frOperations,
      reservations: frReservations,
      restaurant: frRestaurant,
      security: frSecurity,
      signup: frSignup,
      spa: frSpa,
      staff: frStaff,
      tasks: frTasks,
      portalDesk: frPortalDesk,
      settings: frSettings,
      subscription: frSubscription,
    },
    en: {
      accounting: enAccounting,
      activities: enActivities,
      analytics: enAnalytics,
      auth: enAuth,
      billing: enBilling,
      branding: enBranding,
      common: enCommon,
      crm: enCrm,
      errors: errorMessages.en,
      frontDesk: enFrontDesk,
      imports: enImports,
      inventory: enInventory,
      loyalty: enLoyalty,
      messages: enMessages,
      nav: enNav,
      nightAudit: enNightAudit,
      onboarding: enOnboarding,
      operations: enOperations,
      reservations: enReservations,
      restaurant: enRestaurant,
      security: enSecurity,
      signup: enSignup,
      spa: enSpa,
      staff: enStaff,
      tasks: enTasks,
      portalDesk: enPortalDesk,
      settings: enSettings,
      subscription: enSubscription,
    },
  },
  lng: useUiStore.getState().language,
  fallbackLng: 'fr',
  supportedLngs: ['fr', 'en'],
  ns: [
    'accounting',
    'activities',
    'analytics',
    'auth',
    'billing',
    'branding',
    'common',
    'crm',
    'errors',
    'frontDesk',
    'imports',
    'loyalty',
    'messages',
    'nav',
    'operations',
    'portalDesk',
    'reservations',
    'restaurant',
    'security',
    'settings',
    'signup',
    'spa',
    'staff',
    'subscription',
    'tasks',
  ],
  defaultNS: 'common',
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

export default i18n;
