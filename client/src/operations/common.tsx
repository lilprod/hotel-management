import { useQuery } from '@tanstack/react-query';
import { Alert, Button, Empty, Result, Skeleton, Tag } from 'antd';
import { useTranslation } from 'react-i18next';

import { get, opsKeys, qs } from './api';
import type { HkStatus, Priority, RoomLite } from './api';

const PRIORITY_COLORS: Record<Priority, string> = {
  URGENT: 'red',
  HIGH: 'orange',
  NORMAL: 'blue',
  LOW: 'default',
};

export function PriorityTag({ priority }: { priority: Priority }) {
  const { t } = useTranslation('operations');
  return <Tag color={PRIORITY_COLORS[priority]}>{t(`priority.${priority}`)}</Tag>;
}

const HK_COLORS: Record<string, string> = {
  DIRTY: 'red',
  IN_PROGRESS: 'gold',
  CLEAN: 'green',
  INSPECTED: 'cyan',
  OUT_OF_ORDER: 'default',
  OUT_OF_SERVICE: 'default',
};

export function HkStatusTag({ status }: { status: HkStatus | string }) {
  const { t } = useTranslation('operations');
  return <Tag color={HK_COLORS[status] ?? 'default'}>{t(`hk.status.${status}`)}</Tag>;
}

/** Loading / error / empty frame shared by the list screens. */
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
  const { t } = useTranslation('operations');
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
  const { t } = useTranslation('operations');
  return <Result status="info" title={t('noProperty')} />;
}

/** Rooms of a property (id, number, floor) for the pick lists. */
export function useRooms(propertyId: string | null) {
  return useQuery({
    queryKey: [...opsKeys.rooms, propertyId],
    queryFn: async () =>
      (await get<{ items: RoomLite[] }>(`/lodging/rooms${qs({ propertyId, limit: 500 })}`)).items,
    enabled: !!propertyId,
    staleTime: 60_000,
  });
}

export const fmtDateTime = (iso: string | null, locale: string) =>
  iso ? new Date(iso).toLocaleString(locale) : '—';
