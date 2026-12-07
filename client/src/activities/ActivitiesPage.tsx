import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Col,
  Form,
  Input,
  InputNumber,
  Modal,
  Row,
  Select,
  Space,
  Statistic,
  Table,
  Tabs,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { useRealtimeEvents } from '../reservations/realtime';
import { PAYMENT_METHODS } from '../spa/api';
import { GuestSelect, NoProperty, QueryState, addDays, instantOf, money, today, useSpaError } from '../spa/common';
import { ACTIVITY_CATEGORIES, ACTIVITY_EVENT_TYPES, aKeys, aget, apost, qs } from './api';
import type { ActivitiesReport, Activity, ActivityBooking, ActivitySlot } from './api';
import { DateInput } from '../components/DateInput';

/** Activities (L13, OP-65): catalogue, slots with capacity, bookings per participant, reports. */
export function ActivitiesPage() {
  const { t } = useTranslation('activities');
  const { can } = useCan();
  const { propertyId } = useActiveProperty();
  const qc = useQueryClient();
  useRealtimeEvents(ACTIVITY_EVENT_TYPES, () => void qc.invalidateQueries({ queryKey: aKeys.all }));
  const items = [
    { key: 'slots', label: t('tabs.slots'), show: true, children: <SlotsTab propertyId={propertyId} /> },
    { key: 'catalog', label: t('tabs.catalog'), show: true, children: <CatalogTab propertyId={propertyId} /> },
    { key: 'bookings', label: t('tabs.bookings'), show: true, children: <BookingsTab propertyId={propertyId} /> },
    {
      key: 'reports',
      label: t('tabs.reports'),
      show: can('activities.reports.read'),
      children: <ReportsTab propertyId={propertyId} />,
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

/** `YYYY-MM-DDTHH:mm` (local to the establishment) shown with the locale's date format. */
function localStamp(local: string, lang: string): string {
  const d = new Date(`${local.slice(0, 16)}:00Z`);
  if (Number.isNaN(d.getTime())) return local;
  return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short', timeZone: 'UTC' }).format(d);
}

function useActivities(propertyId: string | null) {
  return useQuery({
    queryKey: [...aKeys.list, propertyId],
    queryFn: async () => (await aget<{ items: Activity[] }>(`/${qs({ propertyId })}`)).items,
    enabled: !!propertyId,
  });
}

function CatalogTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('activities');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const q = useActivities(propertyId);
  const [open, setOpen] = useState(false);
  const [form] = Form.useForm();
  const save = useMutation({
    mutationFn: (v: Record<string, unknown>) =>
      apost('/', {
        propertyId,
        name: { fr: v.nameFr },
        category: v.category,
        pricePerPerson: v.pricePerPerson,
        capacity: v.capacity,
        durationMin: v.durationMin ?? undefined,
        meetingPoint: v.meetingPoint || null,
        minAge: v.minAge ?? null,
      }),
    onSuccess: () => {
      void message.success(t('saved'));
      setOpen(false);
      void qc.invalidateQueries({ queryKey: aKeys.all });
    },
    onError: (err) => void message.error(spaError(err)),
  });
  if (!propertyId) return <NoProperty />;
  return (
    <>
      {can('activities.manage') ? (
        <Button type="primary" icon={<PlusOutlined />} onClick={() => setOpen(true)} style={{ marginBottom: 12 }}>
          {t('newActivity')}
        </Button>
      ) : null}
      <QueryState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} empty={!q.data?.length} emptyText={t('empty')}>
        <Table<Activity>
          rowKey="id"
          size="small"
          pagination={false}
          scroll={{ x: 600 }}
          dataSource={q.data ?? []}
          columns={[
            { title: t('activity'), dataIndex: 'label' },
            { title: t('category'), render: (_, a) => <Tag>{t(`categories.${a.category}`)}</Tag> },
            { title: t('pricePerPerson'), align: 'right', render: (_, a) => money(a.pricePerPerson, a.currency) },
            { title: t('capacity'), dataIndex: 'capacity', align: 'right' },
            { title: t('duration'), render: (_, a) => (a.durationMin ? `${a.durationMin} min` : '—') },
            { title: t('meetingPoint'), render: (_, a) => a.meetingPoint ?? '—' },
          ]}
        />
      </QueryState>
      <Modal
        open={open}
        title={t('newActivity')}
        onCancel={() => setOpen(false)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v as Record<string, unknown>)).catch(() => undefined)}
        okButtonProps={{ loading: save.isPending }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false} initialValues={{ category: 'EXCURSION', capacity: 10 }}>
          <Form.Item name="nameFr" label={t('activity')} rules={[{ required: true, message: t('required') }]}>
            <Input maxLength={160} />
          </Form.Item>
          <Form.Item name="category" label={t('category')}>
            <Select options={ACTIVITY_CATEGORIES.map((c) => ({ value: c, label: t(`categories.${c}`) }))} />
          </Form.Item>
          <Space wrap>
            <Form.Item name="pricePerPerson" label={t('pricePerPerson')} rules={[{ required: true, message: t('required') }]}>
              <InputNumber min={0} precision={0} addonAfter="XOF" />
            </Form.Item>
            <Form.Item name="capacity" label={t('capacity')} rules={[{ required: true }]}>
              <InputNumber min={1} max={500} precision={0} />
            </Form.Item>
            <Form.Item name="durationMin" label={t('durationMin')}>
              <InputNumber min={5} max={1440} precision={0} />
            </Form.Item>
            <Form.Item name="minAge" label={t('minAge')}>
              <InputNumber min={0} max={99} precision={0} />
            </Form.Item>
          </Space>
          <Form.Item name="meetingPoint" label={t('meetingPoint')}>
            <Input maxLength={200} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

function SlotsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('activities');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const [from, setFrom] = useState(today());
  const [to, setTo] = useState(addDays(today(), 14));
  const [dialog, setDialog] = useState<null | 'slot' | { book: ActivitySlot }>(null);
  const [form] = Form.useForm();
  const activities = useActivities(propertyId);
  const q = useQuery({
    queryKey: [...aKeys.slots, propertyId, from, to],
    queryFn: () => aget<{ timezone: string; items: ActivitySlot[] }>(`/slots${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  const save = useMutation({
    mutationFn: (v: Record<string, unknown>) => {
      if (dialog === 'slot')
        return apost(`/${String(v.activityId)}/slots`, {
          startAt: instantOf(String(v.start), q.data?.timezone ?? 'UTC'),
          ...(v.capacity ? { capacity: v.capacity } : {}),
        });
      const slot = (dialog as { book: ActivitySlot }).book;
      return apost('/bookings', {
        slotId: slot.id,
        guestId: v.guestId,
        participants: v.participants,
        ...(v.names ? { participantNames: String(v.names).split(',').map((s) => s.trim()).filter(Boolean) } : {}),
      });
    },
    onSuccess: () => {
      void message.success(t('saved'));
      setDialog(null);
      void qc.invalidateQueries({ queryKey: aKeys.all });
    },
    onError: (err) => {
      void message.error(spaError(err));
      void qc.invalidateQueries({ queryKey: aKeys.slots });
    },
  });
  if (!propertyId) return <NoProperty />;
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DateInput aria-label={t('from')} value={from} onChange={(v: string) => v && setFrom(v)} />
        <DateInput aria-label={t('to')} value={to} onChange={(v: string) => v && setTo(v)} />
        {can('activities.manage') ? (
          <Button icon={<PlusOutlined />} onClick={() => setDialog('slot')}>
            {t('newSlot')}
          </Button>
        ) : null}
      </Space>
      <QueryState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} empty={!q.data?.items.length} emptyText={t('noSlot')}>
        <Table<ActivitySlot>
          rowKey="id"
          size="small"
          pagination={{ pageSize: 25 }}
          scroll={{ x: 640 }}
          dataSource={q.data?.items ?? []}
          columns={[
            { title: t('when'), render: (_, s) => localStamp(s.localStart ?? s.startAt, i18n.language) },
            { title: t('activity'), dataIndex: 'activityName' },
            {
              title: t('places'),
              render: (_, s) =>
                s.isCancelled ? (
                  <Tag>{t('cancelled')}</Tag>
                ) : (
                  <Tag color={s.remaining ? 'green' : 'red'}>
                    {t('remaining', { remaining: s.remaining, capacity: s.capacity })}
                  </Tag>
                ),
            },
            { title: t('guide'), render: (_, s) => s.guideName ?? '—' },
            { title: t('pricePerPerson'), align: 'right', render: (_, s) => money(s.pricePerPerson, s.currency) },
            {
              title: '',
              render: (_, s) =>
                can('activities.bookings.manage') && s.remaining > 0 && !s.isCancelled ? (
                  <Button size="small" type="primary" onClick={() => setDialog({ book: s })}>
                    {t('book')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!dialog}
        title={dialog === 'slot' ? t('newSlot') : t('book')}
        onCancel={() => setDialog(null)}
        onOk={() => void form.validateFields().then((v) => save.mutate(v as Record<string, unknown>)).catch(() => undefined)}
        okButtonProps={{ loading: save.isPending }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false} initialValues={{ participants: 1 }}>
          {dialog === 'slot' ? (
            <>
              <Form.Item name="activityId" label={t('activity')} rules={[{ required: true, message: t('required') }]}>
                <Select options={(activities.data ?? []).map((a) => ({ value: a.id, label: a.label }))} />
              </Form.Item>
              <Form.Item name="start" label={t('start')} rules={[{ required: true, message: t('required') }]}>
                <Input type="datetime-local" />
              </Form.Item>
              <Form.Item name="capacity" label={t('capacity')}>
                <InputNumber min={1} max={500} precision={0} />
              </Form.Item>
            </>
          ) : dialog ? (
            <>
              <p>
                {dialog.book.activityName} — {(dialog.book.localStart ?? dialog.book.startAt).replace('T', ' ').slice(0, 16)} ·{' '}
                {t('remaining', { remaining: dialog.book.remaining, capacity: dialog.book.capacity })}
              </p>
              <Form.Item name="guestId" label={t('guest')} rules={[{ required: true, message: t('required') }]}>
                <GuestSelect />
              </Form.Item>
              <Form.Item name="participants" label={t('participants')} rules={[{ required: true }]}>
                <InputNumber min={1} max={dialog.book.remaining} precision={0} />
              </Form.Item>
              <Form.Item name="names" label={t('participantNames')}>
                <Input placeholder={t('participantNamesHint')} />
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>
    </>
  );
}

function BookingsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('activities');
  const { can } = useCan();
  const qc = useQueryClient();
  const spaError = useSpaError();
  const [from, setFrom] = useState(addDays(today(), -7));
  const [to, setTo] = useState(addDays(today(), 30));
  const [dialog, setDialog] = useState<null | { cancel: ActivityBooking } | { pay: ActivityBooking }>(null);
  const [form] = Form.useForm();
  const q = useQuery({
    queryKey: [...aKeys.bookings, propertyId, from, to],
    queryFn: async () => (await aget<{ items: ActivityBooking[] }>(`/bookings${qs({ propertyId, from, to })}`)).items,
    enabled: !!propertyId,
  });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body: unknown }) => apost(path, body),
    onSuccess: () => {
      void message.success(t('saved'));
      setDialog(null);
      void qc.invalidateQueries({ queryKey: aKeys.all });
    },
    onError: (err) => void message.error(spaError(err)),
  });
  if (!propertyId) return <NoProperty />;
  const manage = can('activities.bookings.manage');
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DateInput aria-label={t('from')} value={from} onChange={(v: string) => v && setFrom(v)} />
        <DateInput aria-label={t('to')} value={to} onChange={(v: string) => v && setTo(v)} />
      </Space>
      <QueryState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} empty={!q.data?.length} emptyText={t('noBooking')}>
        <Table<ActivityBooking>
          rowKey="id"
          size="small"
          pagination={{ pageSize: 25 }}
          scroll={{ x: 720 }}
          dataSource={q.data ?? []}
          columns={[
            { title: t('when'), render: (_, b) => localStamp(b.localStart ?? b.startAt, i18n.language) },
            { title: t('activity'), dataIndex: 'activityName' },
            { title: t('guest'), dataIndex: 'guestName' },
            { title: t('participants'), dataIndex: 'participants', align: 'right' },
            { title: t('amount'), align: 'right', render: (_, b) => money(b.amount, b.currency) },
            { title: t('statusLabel'), render: (_, b) => <Tag>{t(`status.${b.status}`)}</Tag> },
            { title: t('settlement'), render: (_, b) => (b.settlement ? t(`settlements.${b.settlement}`) : '—') },
            {
              title: '',
              render: (_, b) =>
                manage && b.status !== 'CANCELLED' ? (
                  <Space size={4} wrap>
                    {!b.settledAt && b.stayId && (b.amount ?? 0) > 0 ? (
                      <Button size="small" onClick={() => act.mutate({ path: `/bookings/${b.id}/charge-room`, body: {} })}>
                        {t('chargeRoom')}
                      </Button>
                    ) : null}
                    {!b.settledAt && (b.amount ?? 0) > 0 ? (
                      <Button
                        size="small"
                        onClick={() => {
                          form.setFieldsValue({ method: 'CASH', amount: b.amount });
                          setDialog({ pay: b });
                        }}
                      >
                        {t('pay')}
                      </Button>
                    ) : null}
                    {b.status === 'BOOKED' ? (
                      <Button size="small" danger onClick={() => setDialog({ cancel: b })}>
                        {t('cancel')}
                      </Button>
                    ) : null}
                  </Space>
                ) : null,
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!dialog}
        title={dialog && 'pay' in dialog ? t('pay') : t('cancel')}
        onCancel={() => setDialog(null)}
        onOk={() =>
          void form.validateFields().then((v) => {
            if (dialog && 'pay' in dialog)
              act.mutate({ path: `/bookings/${dialog.pay.id}/pay`, body: { payments: [{ method: v.method, amount: v.amount }] } });
            else if (dialog) act.mutate({ path: `/bookings/${dialog.cancel.id}/cancel`, body: { reason: v.reason } });
          }).catch(() => undefined)
        }
        okButtonProps={{ loading: act.isPending }}
        destroyOnHidden
      >
        <Form form={form} layout="vertical" preserve={false}>
          {dialog && 'pay' in dialog ? (
            <>
              <Form.Item name="method" label={t('method')} rules={[{ required: true }]}>
                <Select options={PAYMENT_METHODS.map((m) => ({ value: m, label: t(`spa:methods.${m}`) }))} />
              </Form.Item>
              <Form.Item name="amount" label={t('amount')} rules={[{ required: true }]}>
                <InputNumber min={1} precision={0} addonAfter={dialog.pay.currency} />
              </Form.Item>
            </>
          ) : (
            <Form.Item name="reason" label={t('reason')} rules={[{ required: true, min: 3, message: t('reasonMin') }]}>
              <Input.TextArea rows={2} maxLength={300} />
            </Form.Item>
          )}
        </Form>
      </Modal>
    </>
  );
}

function ReportsTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('activities');
  const [from, setFrom] = useState(addDays(today(), -30));
  const [to, setTo] = useState(today());
  const q = useQuery({
    queryKey: [...aKeys.reports, propertyId, from, to],
    queryFn: () => aget<ActivitiesReport>(`/reports${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  if (!propertyId) return <NoProperty />;
  const r = q.data;
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DateInput aria-label={t('from')} value={from} onChange={(v: string) => v && setFrom(v)} />
        <DateInput aria-label={t('to')} value={to} onChange={(v: string) => v && setTo(v)} />
      </Space>
      <QueryState loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} empty={!r} emptyText="">
        {r ? (
          <>
            <Row gutter={[16, 16]}>
              <Col xs={8}>
                <Statistic title={t('bookingsCount')} value={r.bookings} />
              </Col>
              <Col xs={8}>
                <Statistic title={t('participants')} value={r.participants} />
              </Col>
              <Col xs={8}>
                <Statistic title={t('revenue')} value={money(r.revenue, r.currency)} />
              </Col>
            </Row>
            <Card size="small" style={{ marginTop: 16 }}>
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={r.byActivity}
                columns={[
                  { title: t('activity'), dataIndex: 'name' },
                  { title: t('bookingsCount'), dataIndex: 'bookings', align: 'right' },
                  { title: t('participants'), dataIndex: 'participants', align: 'right' },
                  { title: t('revenue'), align: 'right', render: (_, x) => money(x.revenue, r.currency) },
                ]}
              />
            </Card>
          </>
        ) : null}
      </QueryState>
    </>
  );
}
