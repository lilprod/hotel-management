import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { useInventoryLive } from './common';
import { CountsTab } from './CountsTab';
import { MinibarTab } from './MinibarTab';
import { PurchasingTab } from './PurchasingTab';
import { RecipesTab } from './RecipesTab';
import { ReportsTab } from './ReportsTab';
import { StocksTab } from './StocksTab';
import { SuggestionsTab } from './SuggestionsTab';

/** Stocks module (L12): items and levels, purchasing, suggestions, inventories, recipes, minibar, reports. */
export function InventoryPage() {
  const { t } = useTranslation('inventory');
  const { can } = useCan();
  const { propertyId } = useActiveProperty();
  useInventoryLive();
  const items = [
    {
      key: 'stocks',
      label: t('tabs.stocks'),
      show: can('inventory.read'),
      children: <StocksTab propertyId={propertyId} />,
    },
    {
      key: 'purchasing',
      label: t('tabs.purchasing'),
      show: can('inventory.read'),
      children: <PurchasingTab propertyId={propertyId} />,
    },
    {
      key: 'suggestions',
      label: t('tabs.suggestions'),
      show: can('inventory.read'),
      children: <SuggestionsTab propertyId={propertyId} />,
    },
    {
      key: 'counts',
      label: t('tabs.counts'),
      show: can('inventory.read'),
      children: <CountsTab propertyId={propertyId} />,
    },
    {
      key: 'recipes',
      label: t('tabs.recipes'),
      show: can('inventory.read'),
      children: <RecipesTab propertyId={propertyId} />,
    },
    {
      key: 'minibar',
      label: t('tabs.minibar'),
      show: can('inventory.consume') || can('inventory.manage'),
      children: <MinibarTab propertyId={propertyId} />,
    },
    {
      key: 'reports',
      label: t('tabs.reports'),
      show: can('inventory.read'),
      children: <ReportsTab propertyId={propertyId} />,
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
