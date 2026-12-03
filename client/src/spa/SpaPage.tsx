import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { CatalogTab } from './CatalogTab';
import { useSpaLive } from './common';
import { HistoryTab } from './HistoryTab';
import { PackagesTab } from './PackagesTab';
import { PlanningTab } from './PlanningTab';
import { ReportsTab } from './ReportsTab';
import { TeamTab } from './TeamTab';

/** Spa (L13): planning, catalogue, therapists / rooms / hours, packages, history and reports. */
export function SpaPage() {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const { propertyId } = useActiveProperty();
  useSpaLive();
  const items = [
    { key: 'planning', label: t('tabs.planning'), show: true, children: <PlanningTab propertyId={propertyId} /> },
    { key: 'history', label: t('tabs.history'), show: true, children: <HistoryTab propertyId={propertyId} /> },
    { key: 'catalog', label: t('tabs.catalog'), show: true, children: <CatalogTab propertyId={propertyId} /> },
    { key: 'team', label: t('tabs.team'), show: true, children: <TeamTab propertyId={propertyId} /> },
    {
      key: 'packages',
      label: t('tabs.packages'),
      show: can('spa.packages.manage') || can('reservations.read') || can('spa.appointments.read'),
      children: <PackagesTab propertyId={propertyId} />,
    },
    { key: 'reports', label: t('tabs.reports'), show: can('spa.reports.read'), children: <ReportsTab propertyId={propertyId} /> },
  ]
    .filter((i) => i.show)
    .map(({ show: _show, ...i }) => i);
  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<PropertySelect />} />
      <Tabs items={items} destroyOnHidden />
    </>
  );
}
