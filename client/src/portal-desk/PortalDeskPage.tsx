import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App,
  Badge,
  Button,
  Form,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Space,
  Table,
  Tabs,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router-dom';

import { PageHeader } from '@hm/ui';

import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { formatMoney } from '../pages/settings/util';
import { useRealtimeEvents } from '../reservations/realtime';
import { QueryState } from '../staff/common';
import { PORTAL_EVENT_TYPES, pKeys, pget, ppatch, ppost, qs } from './api';
import type {
  BookingRequestRow,
  ContactMessageRow,
  DataRequestRow,
  DepositRow,
  DeskSummary,
  GuestRequestRow,
  PortalBooking,
} from './api';

const STATUS_COLOR: Record<string, string> = {
  PENDING: 'gold',
  SUBMITTED: 'gold',
  CONFIRMED: 'green',
  APPROVED: 'green',
  CONVERTED: 'green',
  NEW: 'gold',
  HANDLED: 'green',
  DONE: 'green',
  OPEN: 'gold',
  IN_PROGRESS: 'blue',
  CANCELLED: 'default',
  DECLINED: 'default',
  REJECTED: 'red',
};

/** Stay dates (YYYY-MM-DD, calendar dates) in the UI locale: "10 janv. 2027". */
const stayDate = (iso: string, lang: string) =>
  new Date(`${iso.slice(0, 10)}T00:00:00Z`).toLocaleDateString(lang, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });

const fullName = (g: { firstName: string; lastName: string } | null | undefined) =>
  g ? `${g.firstName} ${g.lastName}`.trim() : '—';

/**
 * Customer portal desk (L15): reservations booked online, declared deposits to validate, storefront
 * requests (Standard plan), in-stay guest requests and erasure requests. Counters and lists refresh
 * live when the portal sends something to the reception.
 */
export function PortalDeskPage() {
  const { t } = useTranslation('portalDesk');
  const { can, has } = useCan();
  const qc = useQueryClient();
  useRealtimeEvents(PORTAL_EVENT_TYPES, () => void qc.invalidateQueries({ queryKey: pKeys.all }));
  const summary = useQuery({
    queryKey: pKeys.summary,
    queryFn: () => pget<DeskSummary>('/summary'),
  });
  const online = has('portal.booking');
  // `?tab=messages` (bell links) opens a tab directly.
  const [params, setParams] = useSearchParams();
  const count = (n: number | undefined) => <Badge count={n ?? 0} size="small" offset={[6, -2]} />;

  const items = [
    ...(online
      ? [
          {
            key: 'bookings',
            label: (
              <span>
                {t('tabs.bookings')}
                {count(summary.data?.bookings)}
              </span>
            ),
            children: <BookingsTab />,
          },
          {
            key: 'deposits',
            label: (
              <span>
                {t('tabs.deposits')}
                {count(summary.data?.deposits)}
              </span>
            ),
            children: <DepositsTab />,
          },
        ]
      : []),
    {
      key: 'requests',
      label: (
        <span>
          {t('tabs.requests')}
          {count(summary.data?.requests)}
        </span>
      ),
      children: <RequestsTab />,
    },
    {
      key: 'messages',
      label: (
        <span>
          {t('tabs.messages')}
          {count(summary.data?.contactMessages)}
        </span>
      ),
      children: <MessagesTab />,
    },
    {
      key: 'guest-requests',
      label: (
        <span>
          {t('tabs.guestRequests')}
          {count(summary.data?.guestRequests)}
        </span>
      ),
      children: <GuestRequestsTab />,
    },
    ...(can('guests.anonymize')
      ? [
          {
            key: 'erasure',
            label: (
              <span>
                {t('tabs.erasure')}
                {count(summary.data?.dataRequests)}
              </span>
            ),
            children: <ErasureTab />,
          },
        ]
      : []),
  ];

  const wanted = params.get('tab');
  const activeTab = items.some((i) => i.key === wanted) ? wanted! : items[0]?.key;

  return (
    <>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />
      <Tabs
        items={items}
        destroyOnHidden
        aria-label={t('title')}
        activeKey={activeTab}
        onChange={(key) => setParams(key === items[0]?.key ? {} : { tab: key }, { replace: true })}
      />
    </>
  );
}

/** One queue: query + refresh + mutation helpers shared by the tabs. */
function useQueue<T>(name: string, path: string) {
  const qc = useQueryClient();
  const toMessage = useApiError();
  const { message } = App.useApp();
  const query = useQuery({
    queryKey: pKeys.list(name),
    queryFn: () => pget<{ items: T[] }>(path),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: pKeys.all });
  const fail = (err: unknown) => void message.error(toMessage(err));
  return { query, refresh, fail };
}

function StatusTag({ status, label }: { status: string; label: string }) {
  return <Tag color={STATUS_COLOR[status] ?? 'default'}>{label}</Tag>;
}

/** Asks for a reason (3 to 500 characters) before a destructive staff action. */
function ReasonModal({
  open,
  title,
  okText,
  loading,
  onCancel,
  onOk,
}: {
  open: boolean;
  title: string;
  okText: string;
  loading: boolean;
  onCancel: () => void;
  onOk: (reason: string) => void;
}) {
  const { t } = useTranslation('portalDesk');
  const [form] = Form.useForm<{ reason: string }>();
  return (
    <Modal
      open={open}
      title={title}
      okText={okText}
      cancelText={t('cancel')}
      okButtonProps={{ danger: true, loading }}
      onCancel={onCancel}
      onOk={() =>
        void form
          .validateFields()
          .then((v) => onOk(v.reason.trim()))
          .catch(() => undefined)
      }
      afterClose={() => form.resetFields()}
      destroyOnHidden
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="reason"
          label={t('reason')}
          rules={[
            { required: true, whitespace: true, message: t('reasonRequired') },
            { min: 3, message: t('reasonRequired') },
          ]}
        >
          <Input.TextArea rows={3} maxLength={500} showCount />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function BookingsTab() {
  const { message } = App.useApp();
  const { t, i18n } = useTranslation('portalDesk');
  const { can } = useCan();
  const { query, refresh, fail } = useQueue<PortalBooking>('bookings', '/bookings');
  const [declining, setDeclining] = useState<PortalBooking | null>(null);
  const confirm = useMutation({
    mutationFn: (id: string) => ppost(`/bookings/${id}/confirm`, { notifyGuest: true }),
    onSuccess: () => {
      void message.success(t('confirmed'));
      refresh();
    },
    onError: fail,
  });
  const decline = useMutation({
    mutationFn: (v: { id: string; reason: string }) =>
      ppost(`/bookings/${v.id}/decline`, { reason: v.reason, notifyGuest: true }),
    onSuccess: () => {
      setDeclining(null);
      void message.success(t('declined'));
      refresh();
    },
    onError: fail,
  });
  const manage = can('portal.manage');
  return (
    <QueryState
      loading={query.isLoading}
      error={query.error}
      onRetry={() => void query.refetch()}
      empty={!query.data?.items.length}
      emptyText={t('empty.bookings')}
    >
      <Table<PortalBooking>
        rowKey="id"
        dataSource={query.data?.items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('col.number'), dataIndex: 'number' },
          { title: t('col.guest'), render: (_: unknown, r) => fullName(r.guest) },
          {
            title: t('col.stay'),
            render: (_: unknown, r) =>
              `${stayDate(r.arrival, i18n.language)} → ${stayDate(r.departure, i18n.language)}`,
          },
          { title: t('col.rooms'), render: (_: unknown, r) => r.rooms.join(', ') },
          {
            title: t('col.total'),
            align: 'right',
            render: (_: unknown, r) => formatMoney(r.total, r.currency),
          },
          {
            title: t('col.deposit'),
            render: (_: unknown, r) =>
              r.deposits.length ? (
                <StatusTag
                  status={r.deposits[0]!.status}
                  label={`${formatMoney(r.deposits[0]!.amount, r.deposits[0]!.currency)} · ${t(`deposit.${r.deposits[0]!.status}`)}`}
                />
              ) : (
                t('atHotel')
              ),
          },
          {
            title: t('col.status'),
            render: (_: unknown, r) => (
              <StatusTag status={r.status} label={t(`status.${r.status}`)} />
            ),
          },
          {
            title: t('col.actions'),
            fixed: 'right' as const,
            render: (_: unknown, r) =>
              manage &&
              r.status === 'PENDING' &&
              !r.deposits.some((d) => d.status === 'SUBMITTED') ? (
                <Space>
                  <Button
                    size="small"
                    type="primary"
                    loading={confirm.isPending && confirm.variables === r.id}
                    onClick={() => confirm.mutate(r.id)}
                  >
                    {t('confirm')}
                  </Button>
                  <Button size="small" danger onClick={() => setDeclining(r)}>
                    {t('decline')}
                  </Button>
                </Space>
              ) : null,
          },
        ]}
      />
      <ReasonModal
        open={!!declining}
        title={t('declineTitle', { number: declining?.number ?? '' })}
        okText={t('decline')}
        loading={decline.isPending}
        onCancel={() => setDeclining(null)}
        onOk={(reason) => declining && decline.mutate({ id: declining.id, reason })}
      />
    </QueryState>
  );
}

function DepositsTab() {
  const { message } = App.useApp();
  const { t } = useTranslation('portalDesk');
  const { can } = useCan();
  const { query, refresh, fail } = useQueue<DepositRow>('deposits', '/deposits');
  const [rejecting, setRejecting] = useState<DepositRow | null>(null);
  const approve = useMutation({
    mutationFn: (id: string) => ppost(`/deposits/${id}/approve`),
    onSuccess: () => {
      void message.success(t('depositApproved'));
      refresh();
    },
    onError: fail,
  });
  const reject = useMutation({
    mutationFn: (v: { id: string; reason: string }) =>
      ppost(`/deposits/${v.id}/reject`, { reason: v.reason }),
    onSuccess: () => {
      setRejecting(null);
      void message.success(t('depositRejected'));
      refresh();
    },
    onError: fail,
  });
  const manage = can('portal.manage') && can('folio.pay');
  return (
    <QueryState
      loading={query.isLoading}
      error={query.error}
      onRetry={() => void query.refetch()}
      empty={!query.data?.items.length}
      emptyText={t('empty.deposits')}
    >
      <Table<DepositRow>
        rowKey="id"
        dataSource={query.data?.items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('col.number'), render: (_: unknown, r) => r.reservation.number },
          { title: t('col.guest'), render: (_: unknown, r) => fullName(r.reservation.guest) },
          {
            title: t('col.amount'),
            align: 'right',
            render: (_: unknown, r) => formatMoney(r.amount, r.currency),
          },
          { title: t('col.method'), render: (_: unknown, r) => t(`method.${r.method}`) },
          { title: t('col.reference'), dataIndex: 'reference' },
          {
            title: t('col.receipt'),
            render: (_: unknown, r) =>
              r.attachmentUrl ? (
                <a href={r.attachmentUrl} target="_blank" rel="noreferrer">
                  {t('openReceipt')}
                </a>
              ) : (
                '—'
              ),
          },
          {
            title: t('col.status'),
            render: (_: unknown, r) => (
              <StatusTag status={r.status} label={t(`deposit.${r.status}`)} />
            ),
          },
          {
            title: t('col.actions'),
            fixed: 'right' as const,
            render: (_: unknown, r) =>
              manage && r.status === 'SUBMITTED' ? (
                <Space>
                  <Popconfirm
                    title={t('validateConfirmTitle', {
                      amount: formatMoney(r.amount, r.currency),
                      number: r.reservation.number,
                    })}
                    description={t('validateConfirmBody', { reference: r.reference ?? '—' })}
                    okText={t('validate')}
                    cancelText={t('cancel')}
                    onConfirm={() => approve.mutate(r.id)}
                  >
                    <Button
                      size="small"
                      type="primary"
                      loading={approve.isPending && approve.variables === r.id}
                    >
                      {t('validate')}
                    </Button>
                  </Popconfirm>
                  <Button size="small" danger onClick={() => setRejecting(r)}>
                    {t('reject')}
                  </Button>
                </Space>
              ) : null,
          },
        ]}
      />
      <ReasonModal
        open={!!rejecting}
        title={t('rejectTitle', { number: rejecting?.reservation.number ?? '' })}
        okText={t('reject')}
        loading={reject.isPending}
        onCancel={() => setRejecting(null)}
        onOk={(reason) => rejecting && reject.mutate({ id: rejecting.id, reason })}
      />
    </QueryState>
  );
}

function RequestsTab() {
  const { message } = App.useApp();
  const { t, i18n } = useTranslation('portalDesk');
  const { can } = useCan();
  const { query, refresh, fail } = useQueue<BookingRequestRow>('requests', '/booking-requests');
  const handle = useMutation({
    mutationFn: (v: { id: string; action: 'CONVERT' | 'DECLINE' }) =>
      ppost(`/booking-requests/${v.id}/handle`, { action: v.action }),
    onSuccess: () => {
      void message.success(t('handled'));
      refresh();
    },
    onError: fail,
  });
  return (
    <QueryState
      loading={query.isLoading}
      error={query.error}
      onRetry={() => void query.refetch()}
      empty={!query.data?.items.length}
      emptyText={t('empty.requests')}
    >
      <Table<BookingRequestRow>
        rowKey="id"
        dataSource={query.data?.items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('col.guest'), render: (_: unknown, r) => fullName(r) },
          {
            title: t('col.contact'),
            render: (_: unknown, r) => (
              <Typography.Text>
                {r.phone ?? '—'} · {r.email}
              </Typography.Text>
            ),
          },
          {
            title: t('col.stay'),
            render: (_: unknown, r) =>
              `${stayDate(r.arrival, i18n.language)} → ${stayDate(r.departure, i18n.language)}`,
          },
          {
            title: t('col.guests'),
            render: (_: unknown, r) => t('persons', { adults: r.adults, children: r.children }),
          },
          { title: t('col.message'), dataIndex: 'message', ellipsis: true },
          {
            title: t('col.actions'),
            fixed: 'right' as const,
            render: (_: unknown, r) =>
              can('portal.manage') && r.status === 'PENDING' ? (
                <Space>
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => handle.mutate({ id: r.id, action: 'CONVERT' })}
                  >
                    {t('markConverted')}
                  </Button>
                  <Button
                    size="small"
                    onClick={() => handle.mutate({ id: r.id, action: 'DECLINE' })}
                  >
                    {t('decline')}
                  </Button>
                </Space>
              ) : (
                <StatusTag status={r.status} label={t(`status.${r.status}`)} />
              ),
          },
        ]}
      />
    </QueryState>
  );
}

/** Received date and time of a message, in the UI locale. */
const receivedAt = (iso: string, lang: string) =>
  new Date(iso).toLocaleString(lang, { dateStyle: 'medium', timeStyle: 'short' });

const MESSAGE_FILTERS = ['NEW', 'HANDLED', 'ALL'] as const;
type MessageFilter = (typeof MESSAGE_FILTERS)[number];

/** Messages of the storefront contact form (FIX-9): NEW first, detail, « mark as handled ». */
function MessagesTab() {
  const { message } = App.useApp();
  const { t, i18n } = useTranslation('portalDesk');
  const { can } = useCan();
  const qc = useQueryClient();
  const toMessage = useApiError();
  const [filter, setFilter] = useState<MessageFilter>('NEW');
  const [openId, setOpenId] = useState<string | null>(null);
  const query = useInfiniteQuery({
    queryKey: [...pKeys.list('messages'), filter],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) =>
      pget<{ items: ContactMessageRow[]; nextCursor: string | null }>(
        `/contact-messages${qs({ status: filter, limit: 25, cursor: pageParam ?? undefined })}`,
      ),
    getNextPageParam: (last) => last.nextCursor,
  });
  const rows = query.data?.pages.flatMap((p) => p.items) ?? [];
  const open = rows.find((r) => r.id === openId) ?? null;
  const handle = useMutation({
    mutationFn: (id: string) => ppost<ContactMessageRow>(`/contact-messages/${id}/handle`),
    onSuccess: () => {
      void message.success(t('messages.markedHandled'));
      setOpenId(null);
      void qc.invalidateQueries({ queryKey: pKeys.all });
    },
    onError: (err) => void message.error(toMessage(err)),
  });
  const canManage = can('portal.manage');
  const emptyKey =
    filter === 'NEW'
      ? 'empty.messages'
      : filter === 'HANDLED'
        ? 'empty.messagesHandled'
        : 'empty.messagesAll';
  return (
    <Space direction="vertical" size="middle" style={{ width: '100%' }}>
      <Segmented<MessageFilter>
        aria-label={t('messages.filter')}
        value={filter}
        onChange={(v) => setFilter(v)}
        options={MESSAGE_FILTERS.map((f) => ({ value: f, label: t(`messages.${f}`) }))}
      />
      <QueryState
        loading={query.isLoading}
        error={query.error}
        onRetry={() => void query.refetch()}
        empty={!rows.length}
        emptyText={t(emptyKey)}
      >
        <Table<ContactMessageRow>
          rowKey="id"
          dataSource={rows}
          pagination={false}
          scroll={{ x: 'max-content' }}
          onRow={(r) => ({ onDoubleClick: () => setOpenId(r.id) })}
          columns={[
            {
              title: t('messages.received'),
              render: (_: unknown, r) => receivedAt(r.createdAt, i18n.language),
            },
            {
              title: t('messages.from'),
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  <Typography.Text strong>{r.name}</Typography.Text>
                  <Typography.Text type="secondary">{r.email}</Typography.Text>
                </Space>
              ),
            },
            { title: t('messages.subject'), dataIndex: 'subject', ellipsis: true },
            {
              title: t('col.status'),
              render: (_: unknown, r) => (
                <StatusTag status={r.status} label={t(`messages.status.${r.status}`)} />
              ),
            },
            {
              title: t('col.actions'),
              fixed: 'right' as const,
              render: (_: unknown, r) => (
                <Space>
                  <Button size="small" onClick={() => setOpenId(r.id)}>
                    {t('messages.open')}
                  </Button>
                  {canManage && r.status === 'NEW' ? (
                    <Button
                      size="small"
                      type="primary"
                      loading={handle.isPending && handle.variables === r.id}
                      onClick={() => handle.mutate(r.id)}
                    >
                      {t('messages.markHandled')}
                    </Button>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
        {query.hasNextPage ? (
          <Button
            onClick={() => void query.fetchNextPage()}
            loading={query.isFetchingNextPage}
            style={{ marginTop: 12 }}
          >
            {t('messages.more')}
          </Button>
        ) : null}
      </QueryState>
      <Modal
        open={!!open}
        title={open ? `${t('messages.detailTitle')} · ${open.subject}` : ''}
        onCancel={() => setOpenId(null)}
        destroyOnHidden
        footer={
          open ? (
            <Space wrap>
              <Button
                href={`mailto:${open.email}?subject=${encodeURIComponent(`Re: ${open.subject}`)}`}
              >
                {t('messages.reply')}
              </Button>
              {canManage && open.status === 'NEW' ? (
                <Button
                  type="primary"
                  loading={handle.isPending}
                  onClick={() => handle.mutate(open.id)}
                >
                  {t('messages.markHandled')}
                </Button>
              ) : null}
            </Space>
          ) : null
        }
      >
        {open ? (
          <Space direction="vertical" size="small" style={{ width: '100%' }}>
            <Typography.Text type="secondary">
              {t('messages.received')} {receivedAt(open.createdAt, i18n.language)} ·{' '}
              {t('messages.language')} : {t(`messages.locale.${open.locale}`, open.locale)}
            </Typography.Text>
            <Typography.Text strong>{open.name}</Typography.Text>
            <Typography.Text>
              {t('messages.email')} : <a href={`mailto:${open.email}`}>{open.email}</a>
            </Typography.Text>
            {open.phone ? (
              <Typography.Text>
                {t('messages.phone')} :{' '}
                <a href={`tel:${open.phone.replace(/\s+/g, '')}`}>{open.phone}</a>
              </Typography.Text>
            ) : null}
            <Typography.Paragraph
              style={{ whiteSpace: 'pre-wrap', marginTop: 8, marginBottom: 0 }}
              data-testid="contact-message-body"
            >
              {open.message}
            </Typography.Paragraph>
            {open.status === 'HANDLED' && open.handledAt ? (
              <StatusTag
                status="HANDLED"
                label={
                  open.handledByName
                    ? t('messages.handledBy', {
                        name: open.handledByName,
                        date: receivedAt(open.handledAt, i18n.language),
                      })
                    : t('messages.handledAt', { date: receivedAt(open.handledAt, i18n.language) })
                }
              />
            ) : null}
          </Space>
        ) : null}
      </Modal>
    </Space>
  );
}

function GuestRequestsTab() {
  const { t } = useTranslation('portalDesk');
  const { can } = useCan();
  const { query, refresh, fail } = useQueue<GuestRequestRow>('guest-requests', '/guest-requests');
  const setStatus = useMutation({
    mutationFn: (v: { id: string; status: 'IN_PROGRESS' | 'DONE' | 'CANCELLED' }) =>
      ppatch(`/guest-requests/${v.id}`, { status: v.status }),
    onSuccess: refresh,
    onError: fail,
  });
  return (
    <QueryState
      loading={query.isLoading}
      error={query.error}
      onRetry={() => void query.refetch()}
      empty={!query.data?.items.length}
      emptyText={t('empty.guestRequests')}
    >
      <Table<GuestRequestRow>
        rowKey="id"
        dataSource={query.data?.items ?? []}
        pagination={false}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('col.room'), dataIndex: 'roomNumber' },
          { title: t('col.guest'), dataIndex: 'guestName' },
          { title: t('col.type'), render: (_: unknown, r) => t(`type.${r.type}`) },
          { title: t('col.details'), dataIndex: 'details', ellipsis: true },
          {
            title: t('col.status'),
            render: (_: unknown, r) => (
              <StatusTag status={r.status} label={t(`guestStatus.${r.status}`)} />
            ),
          },
          {
            title: t('col.actions'),
            fixed: 'right' as const,
            render: (_: unknown, r) =>
              can('portal.manage') ? (
                <Space>
                  {r.status === 'OPEN' ? (
                    <Button
                      size="small"
                      onClick={() => setStatus.mutate({ id: r.id, status: 'IN_PROGRESS' })}
                    >
                      {t('start')}
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    type="primary"
                    onClick={() => setStatus.mutate({ id: r.id, status: 'DONE' })}
                  >
                    {t('finish')}
                  </Button>
                </Space>
              ) : null,
          },
        ]}
      />
    </QueryState>
  );
}

function ErasureTab() {
  const { message } = App.useApp();
  const { t } = useTranslation('portalDesk');
  const { query, refresh, fail } = useQueue<DataRequestRow>(
    'erasure',
    '/data-requests?status=PENDING',
  );
  const [deciding, setDeciding] = useState<{
    row: DataRequestRow;
    action: 'APPROVE' | 'REJECT';
  } | null>(null);
  const decide = useMutation({
    mutationFn: (v: { id: string; action: 'APPROVE' | 'REJECT'; note?: string }) =>
      ppost(`/data-requests/${v.id}/decision`, { action: v.action, note: v.note }),
    onSuccess: () => {
      setDeciding(null);
      void message.success(t('handled'));
      refresh();
    },
    onError: fail,
  });
  return (
    <QueryState
      loading={query.isLoading}
      error={query.error}
      onRetry={() => void query.refetch()}
      empty={!query.data?.items.length}
      emptyText={t('empty.erasure')}
    >
      <Table<DataRequestRow>
        rowKey="id"
        dataSource={query.data?.items ?? []}
        pagination={false}
        columns={[
          { title: t('col.guest'), dataIndex: 'guestName' },
          { title: t('col.message'), dataIndex: 'note', ellipsis: true },
          { title: t('col.date'), render: (_: unknown, r) => r.createdAt.slice(0, 10) },
          {
            title: t('col.actions'),
            fixed: 'right' as const,
            render: (_: unknown, r) => (
              <Space>
                <Button
                  size="small"
                  danger
                  onClick={() => setDeciding({ row: r, action: 'APPROVE' })}
                >
                  {t('anonymize')}
                </Button>
                <Button size="small" onClick={() => setDeciding({ row: r, action: 'REJECT' })}>
                  {t('refuse')}
                </Button>
              </Space>
            ),
          },
        ]}
      />
      <Modal
        open={!!deciding}
        title={deciding?.action === 'APPROVE' ? t('anonymizeTitle') : t('refuseTitle')}
        okText={deciding?.action === 'APPROVE' ? t('anonymize') : t('refuse')}
        cancelText={t('cancel')}
        okButtonProps={{ danger: deciding?.action === 'APPROVE', loading: decide.isPending }}
        onCancel={() => setDeciding(null)}
        onOk={() => deciding && decide.mutate({ id: deciding.row.id, action: deciding.action })}
        destroyOnHidden
      >
        <Typography.Paragraph>
          {deciding?.action === 'APPROVE'
            ? t('anonymizeWarning', { name: deciding.row.guestName })
            : t('refuseText', { name: deciding?.row.guestName ?? '' })}
        </Typography.Paragraph>
      </Modal>
    </QueryState>
  );
}
