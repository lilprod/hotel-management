export interface PortalRoute {
  key: string;
  path: string;
  /** i18next key in the `nav` namespace. */
  labelKey: string;
  /** Storefront feature of the tenant plan: the route is hidden when the plan lacks it. */
  feature?: 'spa' | 'restaurant' | 'activities';
}

export const portalRoutes: readonly PortalRoute[] = [
  { key: 'home', path: '/', labelKey: 'nav:home' },
  { key: 'accommodations', path: '/accommodations', labelKey: 'nav:accommodations' },
  { key: 'spa', path: '/spa', labelKey: 'nav:spa', feature: 'spa' },
  { key: 'restaurant', path: '/restaurant', labelKey: 'nav:restaurant', feature: 'restaurant' },
  { key: 'activities', path: '/activities', labelKey: 'nav:activities', feature: 'activities' },
  { key: 'contact', path: '/contact', labelKey: 'nav:contact' },
  { key: 'booking', path: '/booking', labelKey: 'nav:booking' },
  { key: 'account', path: '/account', labelKey: 'nav:account' },
];
