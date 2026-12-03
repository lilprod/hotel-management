import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Empty, Result, Select, Skeleton, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { formatMoney } from '../pages/settings/util';
import { get, qs } from '../reservations/api';
import { useRealtimeEvents } from '../reservations/realtime';
import { SPA_EVENT_TYPES, sKeys, sget } from './api';
import type { AppointmentStatus, SpaService, Therapist, TreatmentRoom } from './api';

export { formatMoney };

/** Loading / error / empty frame shared by the spa and activities screens. */
export function QueryState({
  loading,
  error,
  onRetry,
  empty,
  emptyText,
  children,
}: {
  loading: boolean;
  error: unknown;
  onRetry: () => void;
  empty: boolean;
  emptyText: string;
  children: React.ReactNode;
}) {
  const { t } = useTranslation('spa');
  const toMessage = useApiError();
  if (loading) return <Skeleton active paragraph={{ rows: 5 }} aria-label={t('loading')} />;
  if (error)
    return (
      <Alert
        type="error"
        showIcon
        message={toMessage(error)}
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
  const { t } = useTranslation('spa');
  return <Result status="info" title={t('noProperty')} />;
}

/** Error text: the spa reason (SLOT_TAKEN, SLOT_FULL…) when known, else the generic API message. */
export function useSpaError() {
  const { t, i18n } = useTranslation('spa');
  const toMessage = useApiError();
  return (err: unknown): string => {
    if (err instanceof ApiError && err.reason && i18n.exists(`spa:reason.${err.reason}`))
      return t(`reason.${err.reason}`);
    return toMessage(err);
  };
}

const STATUS_COLORS: Record<AppointmentStatus, string> = {
  BOOKED: 'blue',
  CONFIRMED: 'geekblue',
  IN_PROGRESS: 'gold',
  COMPLETED: 'green',
  CANCELLED: 'default',
  NO_SHOW: 'red',
};
export function StatusTag({ status }: { status: AppointmentStatus }) {
  const { t } = useTranslation('spa');
  return <Tag color={STATUS_COLORS[status]}>{t(`status.${status}`)}</Tag>;
}

export function useServices(propertyId: string | null) {
  return useQuery({
    queryKey: [...sKeys.services, propertyId],
    queryFn: async () => (await sget<{ items: SpaService[] }>(`/services${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}
export function useTherapists(propertyId: string | null) {
  return useQuery({
    queryKey: [...sKeys.therapists, propertyId],
    queryFn: async () => (await sget<{ items: Therapist[] }>(`/therapists${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}
export function useRooms(propertyId: string | null) {
  return useQuery({
    queryKey: [...sKeys.rooms, propertyId],
    queryFn: async () => (await sget<{ items: TreatmentRoom[] }>(`/rooms${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}

/** Client search (2 letters at least). */
export function GuestSelect({
  value,
  onChange,
  id,
}: {
  value?: string | undefined;
  onChange?: (id: string | undefined) => void;
  id?: string;
}) {
  const { t } = useTranslation('spa');
  const [term, setTerm] = useState('');
  const q = useQuery({
    queryKey: ['guests', 'search', term],
    queryFn: () =>
      get<{ items: { id: string; firstName: string; lastName: string; phone?: string | null }[] }>(
        `/guests${qs({ search: term, limit: 8 })}`,
      ),
    enabled: term.length >= 2,
  });
  return (
    <Select
      id={id}
      showSearch
      allowClear
      filterOption={false}
      aria-label={t('guest')}
      placeholder={t('guestSearch')}
      value={value}
      onSearch={setTerm}
      onChange={onChange}
      notFoundContent={term.length < 2 ? t('typeToSearch') : undefined}
      options={(q.data?.items ?? []).map((g) => ({
        value: g.id,
        label: `${g.firstName} ${g.lastName}${g.phone ? ` · ${g.phone}` : ''}`,
      }))}
    />
  );
}

/** Refreshes the spa screens on every spa event (other users' bookings, moves…). */
export function useSpaLive() {
  const qc = useQueryClient();
  useRealtimeEvents(SPA_EVENT_TYPES, () => {
    for (const k of [sKeys.planning, sKeys.appointments, sKeys.availability, sKeys.packageBookings])
      void qc.invalidateQueries({ queryKey: k });
  });
}

/** Today in the browser (the server answers in the property time zone). */
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** ISO instant of a local stamp in a time zone (`YYYY-MM-DDTHH:mm`). */
export function instantOf(stamp: string, timeZone: string): string {
  const guess = Date.parse(`${stamp}:00Z`);
  const offset = (at: number) => {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    }).formatToParts(new Date(at));
    const v = (k: string) => Number(parts.find((p) => p.type === k)?.value);
    return Date.UTC(v('year'), v('month') - 1, v('day'), v('hour'), v('minute')) - at;
  };
  const first = guess - offset(guess);
  return new Date(guess - offset(first)).toISOString();
}

export const money = (n: number | null | undefined, currency = 'XOF') =>
  n === null || n === undefined ? '—' : formatMoney(n, currency);
