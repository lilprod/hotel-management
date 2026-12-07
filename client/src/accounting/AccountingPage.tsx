import { Alert, Button, Flex, Select, Tabs, Tag } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { SUBSCRIPTION_PATH } from '../billing/common';
import { useActiveProperty } from '../reservations/property';
import { ChartPanel } from './ChartPanel';
import { ClosingsPanel } from './ClosingsPanel';
import { EntriesPanel } from './EntriesPanel';
import { ExportsPanel } from './ExportsPanel';
import { MappingsPanel } from './MappingsPanel';
import { TaxPanel } from './TaxPanel';
import { cKeys, cget, EXPORT_FEATURE, monthText, previousMonth, qs, type ClosingsResponse } from './api';

/** Upsell of the Standard plan: closing yes, journal exports (EX-50) from Medium. */
export function ExportUpsell() {
  const { t } = useTranslation('accounting');
  return (
    <Alert
      type="info"
      showIcon
      style={{ marginBottom: 16 }}
      message={t('upsell.title')}
      description={t('upsell.body')}
      action={
        <Link to={SUBSCRIPTION_PATH}>
          <Button size="small" type="primary">
            {t('upsell.cta')}
          </Button>
        </Link>
      }
    />
  );
}

/**
 * Accounting (L22a): SYSCOHADA chart, mappings, journal entries and trial balance of a month,
 * exports CSV / Excel (Medium+), monthly closing with period lock, VAT and tourist tax statement.
 */
export function AccountingPage() {
  const { t, i18n } = useTranslation('accounting');
  const { can, has } = useCan();
  const { properties, propertyId, setPropertyId } = useActiveProperty();
  const closings = useQuery({
    queryKey: [...cKeys.closings, propertyId],
    queryFn: () => cget<ClosingsResponse>(`/closings${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const [picked, setPicked] = useState<string | null>(null);
  const businessDate = closings.data?.businessDate;
  const month = picked ?? (businessDate ? previousMonth(businessDate) : null);
  const status = closings.data?.items.find((i) => i.month === month)?.status;
  const exporting = has(EXPORT_FEATURE);
  const options = useMemo(
    () => (closings.data?.items ?? []).map((i) => ({ value: i.month, label: monthText(i.month, i18n.language) })),
    [closings.data, i18n.language],
  );
  const ctx = propertyId && month ? { propertyId, month } : null;
  const tabs = ctx
    ? [
        { key: 'entries', label: t('tabs.entries'), children: <EntriesPanel {...ctx} /> },
        { key: 'chart', label: t('tabs.chart'), children: <ChartPanel /> },
        { key: 'mappings', label: t('tabs.mappings'), children: <MappingsPanel {...ctx} /> },
        {
          key: 'exports',
          label: t('tabs.exports'),
          children: <ExportsPanel {...ctx} enabled={exporting} canExport={can('accounting.export')} />,
        },
        { key: 'closings', label: t('tabs.closings'), children: <ClosingsPanel propertyId={ctx.propertyId} onPick={setPicked} /> },
        ...(can('analytics.read') ? [{ key: 'taxes', label: t('tabs.taxes'), children: <TaxPanel {...ctx} /> }] : []),
      ]
    : [];
  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      {!exporting ? <ExportUpsell /> : null}
      <Flex gap={8} wrap align="center" style={{ marginBottom: 16 }}>
        {properties.length > 1 ? (
          <Select
            aria-label={t('property')}
            value={propertyId ?? undefined}
            onChange={(v) => {
              setPropertyId(v);
              setPicked(null);
            }}
            style={{ minWidth: 200 }}
            options={properties.map((p) => ({ value: p.id, label: p.name }))}
          />
        ) : null}
        <Select
          aria-label={t('month')}
          value={month ?? undefined}
          onChange={setPicked}
          loading={closings.isLoading}
          style={{ minWidth: 200 }}
          options={options}
        />
        {status ? (
          <Tag icon={status === 'CLOSED' ? <LockOutlined /> : undefined} color={status === 'CLOSED' ? 'green' : status === 'REOPENED' ? 'orange' : 'default'}>
            {t(`status.${status}`)}
          </Tag>
        ) : null}
      </Flex>
      {tabs.length ? <Tabs items={tabs} destroyOnHidden /> : null}
    </>
  );
}
