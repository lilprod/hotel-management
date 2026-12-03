import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Empty, Result, Select, Skeleton } from 'antd';
import { useTranslation } from 'react-i18next';

import { useRealtimeEvents } from '../reservations/realtime';
import { INVENTORY_EVENT_TYPES, iKeys, iget, qs } from './api';
import type { Item, Page, Warehouse } from './api';

/** Loading / error / empty frame shared by the screens. */
export function QueryState({
  loading,
  error,
  errorMessage,
  onRetry,
  empty,
  emptyText,
  children,
}: {
  loading: boolean;
  error: boolean;
  errorMessage?: string | undefined;
  onRetry: () => void;
  empty: boolean;
  emptyText: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('inventory');
  if (loading) return <Skeleton active paragraph={{ rows: 6 }} aria-label={t('loading')} />;
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={errorMessage ?? t('loadError')}
        action={
          <Button size="small" onClick={onRetry}>
            {t('retry')}
          </Button>
        }
      />
    );
  if (empty) return <Empty description={emptyText} />;
  return <>{children}</>;
}

export function NoProperty() {
  const { t } = useTranslation('inventory');
  return <Result status="info" title={t('noProperty')} />;
}

/** Stores of a property. */
export function useWarehouses(propertyId: string | null) {
  return useQuery({
    queryKey: [...iKeys.warehouses, propertyId],
    queryFn: async () =>
      (await iget<{ items: Warehouse[] }>(`/warehouses${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}

/** Active items (for the pickers; the catalogue is small enough for one page). */
export function useItems() {
  return useQuery({
    queryKey: [...iKeys.items, 'all'],
    queryFn: async () =>
      (await iget<Page<Item>>(`/items${qs({ limit: 200, active: true })}`)).items,
  });
}

export function WarehouseSelect({
  warehouses,
  value,
  onChange,
  allowAll,
  label,
}: {
  warehouses: Warehouse[];
  value: string | undefined;
  onChange: (id: string | undefined) => void;
  allowAll?: boolean;
  label?: string;
}) {
  const { t } = useTranslation('inventory');
  return (
    <Select
      aria-label={label ?? t('store')}
      placeholder={label ?? t('store')}
      allowClear={!!allowAll}
      value={value}
      onChange={onChange}
      style={{ minWidth: 190 }}
      options={warehouses.filter((w) => w.isActive).map((w) => ({ value: w.id, label: w.name }))}
    />
  );
}

/** Refreshes the live screens on every stock event (alerts, orders). */
export function useInventoryLive() {
  const qc = useQueryClient();
  useRealtimeEvents(INVENTORY_EVENT_TYPES, () => {
    for (const k of [iKeys.levels, iKeys.alerts, iKeys.pos, iKeys.suggestions])
      void qc.invalidateQueries({ queryKey: k });
  });
}
