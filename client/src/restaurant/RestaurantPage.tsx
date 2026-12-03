import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { KitchenTab } from './KitchenTab';
import { MenuTab } from './MenuTab';
import { PosTab } from './PosTab';
import { ReportsTab } from './ReportsTab';
import { ReservationsTab } from './ReservationsTab';
import { SetupTab } from './SetupTab';

/** Restaurant module (L11): touch POS, kitchen screen, menu, table bookings, reports, set-up. */
export function RestaurantPage() {
  const { t } = useTranslation('restaurant');
  const { can } = useCan();
  const { propertyId } = useActiveProperty();
  const items = [
    {
      key: 'pos',
      label: t('tabs.pos'),
      show: can('restaurant.orders.read'),
      children: <PosTab propertyId={propertyId} />,
    },
    {
      key: 'kitchen',
      label: t('tabs.kitchen'),
      show: can('restaurant.orders.read'),
      children: <KitchenTab propertyId={propertyId} />,
    },
    {
      key: 'menu',
      label: t('tabs.menu'),
      show: can('restaurant.orders.read'),
      children: <MenuTab propertyId={propertyId} />,
    },
    {
      key: 'reservations',
      label: t('tabs.reservations'),
      show: can('restaurant.orders.read'),
      children: <ReservationsTab propertyId={propertyId} />,
    },
    {
      key: 'reports',
      label: t('tabs.reports'),
      show: can('restaurant.reports.read'),
      children: <ReportsTab />,
    },
    {
      key: 'setup',
      label: t('tabs.setup'),
      show: can('restaurant.outlets.manage') || can('restaurant.tables.manage'),
      children: <SetupTab propertyId={propertyId} />,
    },
  ]
    .filter((i) => i.show)
    .map(({ show: _show, ...i }) => i);
  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<PropertySelect />} />
      <Tabs items={items} destroyInactiveTabPane />
    </>
  );
}
