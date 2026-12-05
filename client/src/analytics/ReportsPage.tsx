import { Flex, Select, Tabs } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { DateInput } from '../components/DateInput';
import { useActiveProperty } from '../reservations/property';
import { DepartmentsPanel } from './DepartmentsPanel';
import { ForecastPanel } from './ForecastPanel';
import { ReportsPanel } from './ReportsPanel';
import { SchedulesPanel } from './SchedulesPanel';
import { StaffPanel } from './StaffPanel';
import { Locked, UpsellBanner } from './common';
import { addDays, startOfMonth, today } from './format';

type Preset = 'mtd' | 'last7' | 'last30' | 'lastMonth' | 'ytd';

function presetRange(p: Preset, now: string): { from: string; to: string } {
  const y = now.slice(0, 4);
  switch (p) {
    case 'last7':
      return { from: addDays(now, -6), to: now };
    case 'last30':
      return { from: addDays(now, -29), to: now };
    case 'lastMonth': {
      const first = startOfMonth(now);
      const end = addDays(first, -1);
      return { from: startOfMonth(end), to: end };
    }
    case 'ytd':
      return { from: `${y}-01-01`, to: now };
    default:
      return { from: startOfMonth(now), to: now };
  }
}

/**
 * Reports and analytics (OP-101 to OP-104): the report catalogue with period / property / department
 * filters and exports, department KPI, forecasts, staff performance and scheduled sends. A tab the
 * plan or the role does not open is not offered; the Standard plan sees the upsell banner instead.
 */
export function ReportsPage() {
  const { t } = useTranslation('analytics');
  const { can, has } = useCan();
  const { properties, propertyId, setPropertyId } = useActiveProperty();
  const [range, setRange] = useState(() => presetRange('last30', today()));
  const [preset, setPreset] = useState<Preset | 'custom'>('last30');
  const advanced = has('analytics.advanced');
  const filters = { propertyId, from: range.from, to: range.to };

  const tabs = [
    { key: 'reports', label: t('tabs.reports'), children: <ReportsPanel filters={filters} /> },
    ...(advanced && can('analytics.advanced')
      ? [
          { key: 'departments', label: t('tabs.departments'), children: <DepartmentsPanel {...filters} /> },
          { key: 'forecast', label: t('tabs.forecast'), children: <ForecastPanel propertyId={propertyId} /> },
        ]
      : []),
    ...(advanced && can('analytics.staff')
      ? [{ key: 'staff', label: t('tabs.staff'), children: <StaffPanel {...filters} /> }]
      : []),
    ...(can('reports.schedule') || can('reports.read')
      ? [{ key: 'schedules', label: t('tabs.schedules'), children: <SchedulesPanel propertyId={propertyId} /> }]
      : []),
  ];
  return (
    <>
      <PageHeader title={t('reports.title')} subtitle={t('reports.subtitle')} />
      {!advanced ? <UpsellBanner /> : null}
      <Flex gap={8} wrap align="center" style={{ marginBottom: 16 }}>
        {properties.length > 1 ? (
          <Select
            aria-label={t('property')}
            value={propertyId ?? undefined}
            onChange={setPropertyId}
            style={{ minWidth: 200 }}
            options={properties.map((p) => ({ value: p.id, label: p.name }))}
          />
        ) : null}
        <Select
          aria-label={t('reports.period')}
          value={preset}
          style={{ minWidth: 170 }}
          onChange={(v) => {
            setPreset(v);
            if (v !== 'custom') setRange(presetRange(v, today()));
          }}
          options={[
            { value: 'mtd', label: t('presets.mtd') },
            { value: 'last7', label: t('presets.last7') },
            { value: 'last30', label: t('presets.last30') },
            { value: 'lastMonth', label: t('presets.lastMonth') },
            { value: 'ytd', label: t('presets.ytd') },
            { value: 'custom', label: t('presets.custom') },
          ]}
        />
        <DateInput
          aria-label={t('reports.from')}
          value={range.from}
          max={range.to}
          onChange={(v) => {
            if (v) {
              setPreset('custom');
              setRange((r) => ({ ...r, from: v }));
            }
          }}
        />
        <DateInput
          aria-label={t('reports.to')}
          value={range.to}
          min={range.from}
          onChange={(v) => {
            if (v) {
              setPreset('custom');
              setRange((r) => ({ ...r, to: v }));
            }
          }}
        />
      </Flex>
      {tabs.length ? <Tabs items={tabs} destroyOnHidden /> : <Locked reason="permission" />}
    </>
  );
}
