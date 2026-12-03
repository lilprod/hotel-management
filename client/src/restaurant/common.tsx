import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Empty, Result, Select, Skeleton } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useRealtimeEvents } from '../reservations/realtime';
import { RESTAURANT_EVENT_TYPES, qs, rKeys, rget } from './api';
import type { Outlet } from './api';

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
  errorMessage?: string;
  onRetry: () => void;
  empty: boolean;
  emptyText: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('restaurant');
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
  const { t } = useTranslation('restaurant');
  return <Result status="info" title={t('noProperty')} />;
}

/** Outlets of a property. */
export function useOutlets(propertyId: string | null) {
  return useQuery({
    queryKey: [...rKeys.outlets, propertyId],
    queryFn: async () => (await rget<{ items: Outlet[] }>(`/outlets${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}

/** Outlet choice for a screen: the first outlet of the allowed types until the user picks one. */
export function useActiveOutlet(propertyId: string | null, types?: readonly string[]) {
  const outlets = useOutlets(propertyId);
  const [picked, setPicked] = useState<string | null>(null);
  const list = (outlets.data ?? []).filter((o) => !types || types.includes(o.type));
  const outlet = list.find((o) => o.id === picked) ?? list[0] ?? null;
  return {
    query: outlets,
    outlets: list,
    outlet,
    outletId: outlet?.id ?? null,
    setOutletId: setPicked,
  };
}

export function OutletSelect({
  outlets,
  value,
  onChange,
}: {
  outlets: Outlet[];
  value: string | null;
  onChange: (id: string) => void;
}) {
  const { t } = useTranslation('restaurant');
  return (
    <Select
      aria-label={t('outlet')}
      value={value ?? undefined}
      onChange={onChange}
      style={{ minWidth: 200 }}
      options={outlets.map((o) => ({ value: o.id, label: o.name }))}
    />
  );
}

/** Refreshes the live screens on every restaurant event (kitchen, floor, orders, bookings). */
export function useRestaurantLive() {
  const qc = useQueryClient();
  useRealtimeEvents(RESTAURANT_EVENT_TYPES, () => {
    for (const k of [
      rKeys.floor,
      rKeys.order,
      rKeys.kitchen,
      rKeys.reservations,
      rKeys.availability,
    ])
      void qc.invalidateQueries({ queryKey: k });
  });
}

export const hhmm = (iso: string, locale: string) =>
  new Date(iso).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
