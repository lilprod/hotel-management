import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntApp,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { qs, rKeys, rget, rpost, todayLocal, useRestaurantError } from './api';
import type { FloorTable, TableReservation } from './api';
import {
  NoProperty,
  OutletSelect,
  QueryState,
  hhmm,
  useActiveOutlet,
  useRestaurantLive,
} from './common';

interface DayList {
  items: TableReservation[];
  covers: number;
  residentCovers: number;
}
interface Availability {
  slots: {
    startAt: string;
    remainingResident: number;
    remainingPublic: number;
    keptForResidents: number;
    bookable: boolean;
  }[];
}

const STATUS_COLORS: Record<string, string> = {
  BOOKED: 'blue',
  SEATED: 'green',
  COMPLETED: 'default',
  CANCELLED: 'red',
  NO_SHOW: 'volcano',
};

interface BookingForm {
  guestName?: string;
  phone?: string;
  partySize: number;
  startAt: string;
  tableId?: string;
  stayId?: string;
  notes?: string;
}

/** Table reservations of a day: list, slots with the covers left, seating, no-shows. */
export function ReservationsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const qc = useQueryClient();
  const { query, outlets, outletId, setOutletId } = useActiveOutlet(propertyId);
  const [date, setDate] = useState(todayLocal());
  const [creating, setCreating] = useState(false);
  const [form] = Form.useForm<BookingForm>();
  useRestaurantLive();

  const list = useQuery({
    queryKey: [...rKeys.reservations, outletId, date],
    queryFn: () => rget<DayList>(`/table-reservations${qs({ outletId, date })}`),
    enabled: !!outletId,
  });
  const slots = useQuery({
    queryKey: [...rKeys.availability, outletId, date],
    queryFn: () =>
      rget<Availability>(`/table-reservations/availability${qs({ outletId, date, partySize: 1 })}`),
    enabled: !!outletId,
  });
  const tables = useQuery({
    queryKey: [...rKeys.floor, outletId, 'tables'],
    queryFn: () => rget<{ tables: FloorTable[] }>(`/outlets/${outletId}/floor`),
    enabled: !!outletId && creating,
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: rKeys.reservations });
    void qc.invalidateQueries({ queryKey: rKeys.availability });
    void qc.invalidateQueries({ queryKey: rKeys.floor });
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const create = useMutation({
    mutationFn: (v: BookingForm) =>
      rpost('/table-reservations', {
        outletId,
        partySize: v.partySize,
        startAt: new Date(v.startAt).toISOString(),
        ...(v.guestName ? { guestName: v.guestName } : {}),
        ...(v.phone ? { phone: v.phone } : {}),
        ...(v.tableId ? { tableId: v.tableId } : {}),
        ...(v.stayId ? { stayId: v.stayId } : {}),
        ...(v.notes ? { notes: v.notes } : {}),
      }),
    onSuccess: () => {
      setCreating(false);
      void message.success(t('booking.created'));
      refresh();
    },
    onError: fail,
  });
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: string }) =>
      rpost(`/table-reservations/${v.id}/status`, { status: v.status }),
    onSuccess: refresh,
    onError: fail,
  });

  if (!propertyId) return <NoProperty />;
  const canManage = can('restaurant.reservations.manage');
  return (
    <QueryState
      loading={query.isLoading}
      error={query.isError}
      onRetry={() => void query.refetch()}
      empty={outlets.length === 0}
      emptyText={t('noOutlet')}
    >
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <OutletSelect outlets={outlets} value={outletId} onChange={setOutletId} />
        <label>
          {t('booking.date')}{' '}
          <Input
            type="date"
            aria-label={t('booking.date')}
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            style={{ width: 160 }}
          />
        </label>
        {canManage ? (
          <Button
            type="primary"
            icon={<PlusOutlined />}
            onClick={() => {
              form.resetFields();
              form.setFieldsValue({ partySize: 2, startAt: `${date}T19:30` });
              setCreating(true);
            }}
          >
            {t('booking.new')}
          </Button>
        ) : null}
      </Flex>

      {list.data ? (
        <Typography.Paragraph type="secondary">
          {t('booking.covers', { count: list.data.covers, residents: list.data.residentCovers })}
        </Typography.Paragraph>
      ) : null}
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={(list.data?.items.length ?? 0) === 0}
        emptyText={t('booking.empty')}
      >
        <Table<TableReservation>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={list.data?.items ?? []}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('booking.startAt'),
              key: 'time',
              render: (_: unknown, r) => hhmm(r.startAt, i18n.language),
            },
            {
              title: t('booking.guestName'),
              key: 'name',
              render: (_: unknown, r) => (
                <Space>
                  {r.guestName ?? '—'}
                  {r.isResident ? <Tag color="gold">{t('booking.resident')}</Tag> : null}
                </Space>
              ),
            },
            { title: t('booking.partySize'), dataIndex: 'partySize' },
            {
              title: t('booking.table'),
              key: 'table',
              render: (_: unknown, r) => r.tableNumber ?? '—',
            },
            {
              title: '',
              key: 'status',
              render: (_: unknown, r) => (
                <Tag color={STATUS_COLORS[r.status]}>{t(`booking.status.${r.status}`)}</Tag>
              ),
            },
            {
              title: '',
              key: 'actions',
              render: (_: unknown, r) =>
                canManage && (r.status === 'BOOKED' || r.status === 'SEATED') ? (
                  <Space wrap>
                    {r.status === 'BOOKED' ? (
                      <>
                        <Button
                          size="small"
                          type="primary"
                          disabled={!r.tableId}
                          onClick={() => setStatus.mutate({ id: r.id, status: 'SEATED' })}
                        >
                          {t('booking.seat')}
                        </Button>
                        <Button
                          size="small"
                          onClick={() => setStatus.mutate({ id: r.id, status: 'NO_SHOW' })}
                        >
                          {t('booking.noShow')}
                        </Button>
                        <Button
                          size="small"
                          danger
                          onClick={() => setStatus.mutate({ id: r.id, status: 'CANCELLED' })}
                        >
                          {t('booking.cancel')}
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="small"
                        onClick={() => setStatus.mutate({ id: r.id, status: 'COMPLETED' })}
                      >
                        {t('booking.complete')}
                      </Button>
                    )}
                  </Space>
                ) : null,
            },
          ]}
        />
      </QueryState>

      {slots.data && slots.data.slots.length > 0 ? (
        <>
          <Typography.Title level={5} style={{ marginTop: 24 }}>
            {t('booking.slots')}
          </Typography.Title>
          <Space wrap>
            {slots.data.slots.map((s) => (
              <Tag
                key={s.startAt}
                color={s.remainingPublic > 0 ? 'green' : s.remainingResident > 0 ? 'gold' : 'red'}
              >
                {hhmm(s.startAt, i18n.language)} · {t('booking.left', { count: s.remainingPublic })}
                {s.keptForResidents > 0
                  ? ` · ${t('booking.keptForResidents', { count: s.keptForResidents })}`
                  : ''}
              </Tag>
            ))}
          </Space>
        </>
      ) : null}

      <Modal
        open={creating}
        title={t('booking.new')}
        onCancel={() => setCreating(false)}
        onOk={() => void form.validateFields().then((v) => create.mutate(v))}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{ loading: create.isPending }}
        destroyOnClose
      >
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="guestName" label={t('booking.guestName')}>
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="phone" label={t('booking.phone')}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="partySize" label={t('booking.partySize')} rules={[{ required: true }]}>
            <InputNumber min={1} max={60} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item name="startAt" label={t('booking.startAt')} rules={[{ required: true }]}>
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item name="tableId" label={t('booking.table')}>
            <Select
              allowClear
              options={(tables.data?.tables ?? []).map((tb) => ({
                value: tb.id,
                label: `${tb.number} (${tb.capacity})`,
              }))}
            />
          </Form.Item>
          <Form.Item name="stayId" label={t('booking.stayId')}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="notes" label={t('booking.notes')}>
            <Input.TextArea maxLength={300} rows={2} />
          </Form.Item>
        </Form>
      </Modal>
    </QueryState>
  );
}
