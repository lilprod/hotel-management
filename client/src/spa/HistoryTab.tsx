import { useQuery } from '@tanstack/react-query';
import { Alert, Card, Input, Select, Space, Table, Timeline } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { AppointmentDrawer } from './AppointmentDrawer';
import { APPOINTMENT_STATUSES, qs, sKeys, sget } from './api';
import type { Appointment, AppointmentStatus, TreatmentRecord } from './api';
import { GuestSelect, NoProperty, QueryState, StatusTag, addDays, money, today, useSpaError } from './common';

/** Appointments of a period, filterable by client / status, and the client treatment file (OP-64). */
export function HistoryTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const { can } = useCan();
  const spaError = useSpaError();
  const [from, setFrom] = useState(addDays(today(), -30));
  const [to, setTo] = useState(addDays(today(), 30));
  const [guestId, setGuestId] = useState<string | undefined>();
  const [status, setStatus] = useState<AppointmentStatus | undefined>();
  const [detail, setDetail] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [...sKeys.appointments, propertyId, from, to, guestId, status],
    queryFn: async () =>
      (await sget<{ items: Appointment[] }>(`/appointments${qs({ propertyId, from, to, guestId, status })}`)).items,
    enabled: !!propertyId,
  });
  const records = useQuery({
    queryKey: [...sKeys.records, guestId],
    queryFn: () => sget<{ items: TreatmentRecord[] }>(`/records${qs({ guestId })}`),
    enabled: !!guestId && can('spa.records.read'),
  });
  if (!propertyId) return <NoProperty />;
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input type="date" aria-label={t('from')} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <Input type="date" aria-label={t('to')} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
        <div style={{ minWidth: 220 }}>
          <GuestSelect value={guestId} onChange={setGuestId} />
        </div>
        <Select
          allowClear
          aria-label={t('statusLabel')}
          placeholder={t('statusLabel')}
          style={{ minWidth: 150 }}
          value={status}
          onChange={setStatus}
          options={APPOINTMENT_STATUSES.map((s) => ({ value: s, label: t(`status.${s}`) }))}
        />
      </Space>
      <QueryState
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        empty={!list.data?.length}
        emptyText={t('history.empty')}
      >
        <Table<Appointment>
          rowKey="id"
          size="small"
          scroll={{ x: 720 }}
          dataSource={list.data ?? []}
          pagination={{ pageSize: 25 }}
          onRow={(a) => ({ onClick: () => setDetail(a.id), style: { cursor: 'pointer' } })}
          columns={[
            { title: t('when'), render: (_, a) => (a.localStart ?? a.startAt).replace('T', ' ').slice(0, 16) },
            { title: t('service'), dataIndex: 'serviceName' },
            { title: t('guest'), dataIndex: 'guestName' },
            { title: t('therapist'), dataIndex: 'therapistName' },
            { title: t('statusLabel'), render: (_, a) => <StatusTag status={a.status} /> },
            { title: t('price'), align: 'right', render: (_, a) => money(a.price, a.currency) },
            {
              title: t('settlement.label'),
              render: (_, a) => (a.settlement ? t(`settlement.${a.settlement}`) : '—'),
            },
          ]}
        />
      </QueryState>
      {guestId && can('spa.records.read') ? (
        <Card size="small" title={t('history.records')} style={{ marginTop: 16 }}>
          {records.isError ? (
            <Alert type="error" showIcon message={spaError(records.error)} />
          ) : (
            <QueryState
              loading={records.isLoading}
              error={null}
              onRetry={() => void records.refetch()}
              empty={!records.data?.items.length}
              emptyText={t('history.noRecord')}
            >
              <Alert type="info" showIcon message={t('recordPrivacy')} style={{ marginBottom: 12 }} />
              <Timeline
                items={(records.data?.items ?? []).map((r) => ({
                  children: (
                    <div>
                      <strong>{r.date.slice(0, 10)}</strong> · {r.serviceName} · {r.therapistName}
                      {r.therapistNotes ? <div>{r.therapistNotes}</div> : null}
                      {r.contraindications ? (
                        <div>
                          <em>{t('contraindications')} :</em> {r.contraindications}
                        </div>
                      ) : null}
                    </div>
                  ),
                }))}
              />
            </QueryState>
          )}
        </Card>
      ) : null}
      <AppointmentDrawer id={detail} onClose={() => setDetail(null)} />
    </>
  );
}
