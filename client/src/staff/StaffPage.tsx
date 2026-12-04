import { Tabs } from 'antd';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { useStaffLive } from './common';
import { EmployeesTab } from './EmployeesTab';
import { LeavesTab } from './LeavesTab';
import { PlanningTab } from './PlanningTab';
import { TimeclockTab } from './TimeclockTab';
import { TimesheetsTab } from './TimesheetsTab';

/**
 * Staff & HR (L10): employee files, weekly planning, clock, timesheets and leaves. Each tab is
 * shown according to the plan features (`hr.shifts`, `hr.timeclock`) and the permissions.
 */
export function StaffPage() {
  const { t } = useTranslation('staff');
  const { can, has } = useCan();
  const { propertyId } = useActiveProperty();
  useStaffLive();
  const shifts = has('hr.shifts');
  const clock = has('hr.timeclock');
  const items = [
    {
      key: 'planning',
      label: t('tabs.planning'),
      show: shifts && (can('hr.read') || can('hr.self')),
      children: <PlanningTab propertyId={propertyId} />,
    },
    {
      key: 'clock',
      label: t('tabs.clock'),
      show: clock && can('hr.self'),
      children: <TimeclockTab />,
    },
    {
      key: 'timesheets',
      label: t('tabs.timesheets'),
      show: clock && can('hr.timeclock.read'),
      children: <TimesheetsTab propertyId={propertyId} />,
    },
    {
      key: 'leaves',
      label: t('tabs.leaves'),
      show: shifts && (can('hr.self') || can('hr.read') || can('hr.leaves.manage')),
      children: <LeavesTab />,
    },
    {
      key: 'employees',
      label: t('tabs.employees'),
      show: can('hr.read'),
      children: <EmployeesTab propertyId={propertyId} />,
    },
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
