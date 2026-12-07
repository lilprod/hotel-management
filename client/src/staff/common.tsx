import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Empty, Skeleton } from 'antd';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { departmentLabel } from '../lib/departments';
import { useRealtimeEvents } from '../reservations/realtime';
import { HR_EVENT_TYPES, hKeys, hget } from './api';
import type { Department, Employee } from './api';

/** Loading / error / empty frame shared by the staff screens. */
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
  const { t } = useTranslation('staff');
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

/** Error text: the staff reason (SCHEDULE_CONFLICT, PIN_LOCKED…) when known, else the generic one. */
export function useStaffError() {
  const { t, i18n } = useTranslation('staff');
  const toMessage = useApiError();
  return (err: unknown): string => {
    if (err instanceof ApiError && err.reason && i18n.exists(`staff:reason.${err.reason}`))
      return t(`reason.${err.reason}`);
    return toMessage(err);
  };
}

/** Refreshes the staff screens on every staff event (published week, clock, leave decision…). */
export function useStaffLive() {
  const qc = useQueryClient();
  useRealtimeEvents(HR_EVENT_TYPES, () => {
    void qc.invalidateQueries({ queryKey: hKeys.all });
  });
}

export function useDepartments(propertyId: string | null) {
  return useQuery({
    queryKey: [...hKeys.departments, propertyId],
    queryFn: async () => (await hget<{ items: Department[] }>('/departments')).items,
    select: (items) =>
      (propertyId ? items.filter((d) => d.propertyId === propertyId) : items).map((d) => ({
        ...d,
        name: departmentLabel(d),
      })),
  });
}

/** The employee file linked to my account (null when none). */
export function useMyEmployee() {
  return useQuery({
    queryKey: hKeys.me,
    queryFn: async () => (await hget<{ employee: Employee | null }>('/me')).employee,
  });
}

export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Monday of the week of `day`. */
export const mondayOf = (day: string) => {
  const wd = new Date(`${day}T00:00:00Z`).getUTCDay();
  return addDays(day, -((wd + 6) % 7));
};
/** ISO instant of a local stamp (`YYYY-MM-DDTHH:mm`) in a time zone. */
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
