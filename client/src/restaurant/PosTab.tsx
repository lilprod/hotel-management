import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Col,
  Empty,
  Flex,
  Input,
  InputNumber,
  Modal,
  Radio,
  Row,
  Segmented,
  Select,
  Space,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ALLERGEN_LABELS } from '@hm/shared';

import { useCan } from '../auth/useCan';
import { useRooms } from '../operations/common';
import { allergyConflictsOf, formatXof, rKeys, rget, rpost, useRestaurantError } from './api';
import type {
  AllergyConflict,
  Floor,
  FloorStatus,
  FloorTable,
  Menu,
  MenuItem,
  ModifierGroup,
  Order,
  OrderItem,
} from './api';
import {
  NoProperty,
  OutletSelect,
  QueryState,
  hhmm,
  useActiveOutlet,
  useRestaurantLive,
} from './common';

const STATUS_COLORS: Record<FloorStatus, string> = {
  FREE: '#52c41a',
  OCCUPIED: '#fa8c16',
  RESERVED: '#1677ff',
  BILL_REQUESTED: '#eb2f96',
  OUT_OF_SERVICE: '#8c8c8c',
};

const ITEM_COLORS: Record<string, string> = {
  PENDING: 'default',
  SENT: 'blue',
  PREPARING: 'gold',
  READY: 'green',
  SERVED: 'cyan',
  VOID: 'red',
};

const PAY_METHODS = [
  'CASH',
  'CARD',
  'MIXX',
  'MOOV_MONEY',
  'BANK_TRANSFER',
  'LOYALTY_POINTS',
] as const;
const CLOSED = ['PAID', 'CHARGED_TO_ROOM', 'VOID'];

/** Modal asking for a mandatory reason (discount, offer, cancellation: OP-54). */
function ReasonModal({
  open,
  title,
  onOk,
  onCancel,
  loading,
  children,
  extraValid = true,
}: {
  open: boolean;
  title: string;
  onOk: (reason: string) => void;
  onCancel: () => void;
  loading?: boolean;
  children?: React.ReactNode;
  extraValid?: boolean;
}) {
  const { t } = useTranslation('restaurant');
  const [reason, setReason] = useState('');
  const valid = reason.trim().length >= 3 && extraValid;
  return (
    <Modal
      open={open}
      title={title}
      onCancel={onCancel}
      onOk={() => onOk(reason.trim())}
      okText={t('confirm')}
      cancelText={t('cancel')}
      okButtonProps={{ disabled: !valid, loading }}
      destroyOnHidden
      afterClose={() => setReason('')}
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        {children}
        <label>
          {t('order.reason')}
          <Input
            aria-label={t('order.reason')}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={200}
          />
        </label>
        {reason.length > 0 && reason.trim().length < 3 ? (
          <Typography.Text type="danger">{t('order.reasonMin')}</Typography.Text>
        ) : null}
      </Space>
    </Modal>
  );
}

/** Service view: floor plan, then the order of the selected table with the touch menu. */
export function PosTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const qc = useQueryClient();
  const { query, outlets, outlet, outletId, setOutletId } = useActiveOutlet(propertyId);
  const [orderId, setOrderId] = useState<string | null>(null);
  const [opening, setOpening] = useState<{
    tableId: string | null;
    type: 'DINE_IN' | 'TAKEAWAY' | 'ROOM';
    label: string;
  } | null>(null);
  const [covers, setCovers] = useState<number | null>(2);
  const [roomId, setRoomId] = useState<string | undefined>();
  useRestaurantLive();
  const rooms = useRooms(opening?.type === 'ROOM' ? propertyId : null);

  const floor = useQuery({
    queryKey: [...rKeys.floor, outletId],
    queryFn: () => rget<Floor>(`/outlets/${outletId}/floor`),
    enabled: !!outletId,
  });

  const open = useMutation({
    mutationFn: () =>
      rpost<Order>('/orders', {
        outletId,
        type: opening!.type,
        ...(opening!.tableId ? { tableId: opening!.tableId } : {}),
        ...(opening!.type === 'ROOM' ? { roomId } : {}),
        ...(opening!.type === 'DINE_IN' && covers ? { covers } : {}),
      }),
    onSuccess: (o) => {
      setOrderId(o.id);
      setOpening(null);
      void qc.invalidateQueries({ queryKey: rKeys.floor });
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  if (!propertyId) return <NoProperty />;
  const pick = (tb: FloorTable) => {
    const current = tb.orders[0];
    if (current) setOrderId(current.id);
    else if (tb.status !== 'OUT_OF_SERVICE')
      setOpening({
        tableId: tb.id,
        type: 'DINE_IN',
        label: t('floor.openTable', { number: tb.number }),
      });
  };

  return (
    <QueryState
      loading={query.isLoading}
      error={query.isError}
      onRetry={() => void query.refetch()}
      empty={outlets.length === 0}
      emptyText={t('noOutlet')}
    >
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <OutletSelect
          outlets={outlets}
          value={outletId}
          onChange={(id) => {
            setOutletId(id);
            setOrderId(null);
          }}
        />
        <Button
          onClick={() =>
            setOpening({ tableId: null, type: 'TAKEAWAY', label: t('floor.newTakeaway') })
          }
        >
          {t('floor.newTakeaway')}
        </Button>
        <Button
          onClick={() => setOpening({ tableId: null, type: 'ROOM', label: t('floor.newRoom') })}
        >
          {t('floor.newRoom')}
        </Button>
        {floor.data ? (
          <Space size={4} wrap>
            {(Object.keys(STATUS_COLORS) as FloorStatus[]).map((s) => (
              <Tag key={s} color={STATUS_COLORS[s]}>
                {t(`floor.status.${s}`)} {floor.data.summary[s] ?? 0}
              </Tag>
            ))}
          </Space>
        ) : null}
      </Flex>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={orderId ? 10 : 24}>
          <Typography.Title level={4} style={{ marginTop: 0 }}>
            {t('floor.title')}
          </Typography.Title>
          <QueryState
            loading={floor.isLoading}
            error={floor.isError}
            errorMessage={floor.isError ? toMessage(floor.error) : undefined}
            onRetry={() => void floor.refetch()}
            empty={
              (floor.data?.tables.length ?? 0) === 0 && (floor.data?.looseOrders.length ?? 0) === 0
            }
            emptyText={t('floor.empty')}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(130px, 1fr))',
                gap: 12,
              }}
            >
              {floor.data?.tables.map((tb) => (
                <button
                  key={tb.id}
                  type="button"
                  onClick={() => pick(tb)}
                  aria-label={`${t('floor.status.' + tb.status)} ${tb.number}`}
                  data-status={tb.status}
                  style={{
                    minHeight: 84,
                    padding: tb.shape === 'ROUND' ? '12px 22px' : 8,
                    textAlign: tb.shape === 'ROUND' ? 'center' : 'left',
                    ...(tb.shape === 'ROUND'
                      ? {
                          display: 'flex',
                          flexDirection: 'column' as const,
                          alignItems: 'center',
                          justifyContent: 'center',
                        }
                      : {}),
                    cursor: tb.status === 'OUT_OF_SERVICE' ? 'not-allowed' : 'pointer',
                    borderRadius: tb.shape === 'ROUND' ? 999 : 8,
                    border: `2px solid ${STATUS_COLORS[tb.status]}`,
                    background: 'transparent',
                    color: 'inherit',
                    outline:
                      orderId && tb.orders.some((o) => o.id === orderId)
                        ? '3px solid #1677ff'
                        : 'none',
                  }}
                >
                  <strong>{tb.number}</strong>{' '}
                  <Typography.Text type="secondary">
                    {tb.zone ? `${tb.zone} · ` : ''}
                    {t('floor.covers', { count: tb.capacity })}
                  </Typography.Text>
                  <div style={{ color: STATUS_COLORS[tb.status] }}>
                    {t(`floor.status.${tb.status}`)}
                  </div>
                  {tb.orders[0] ? <div>{formatXof(tb.orders[0].total, i18n.language)}</div> : null}
                  {tb.reservation ? (
                    <div style={{ fontSize: 12 }}>
                      {t('floor.booking', {
                        name: tb.reservation.guestName ?? '—',
                        time: hhmm(tb.reservation.startAt, i18n.language),
                        count: tb.reservation.partySize,
                      })}
                    </div>
                  ) : null}
                </button>
              ))}
            </div>
            {floor.data && floor.data.looseOrders.length > 0 ? (
              <>
                <Typography.Title level={5}>{t('floor.looseOrders')}</Typography.Title>
                <Space wrap>
                  {floor.data.looseOrders.map((o) => (
                    <Button key={o.id} onClick={() => setOrderId(o.id)}>
                      {o.number} · {t(`order.type.${o.type}`)} · {formatXof(o.total, i18n.language)}
                    </Button>
                  ))}
                </Space>
              </>
            ) : null}
          </QueryState>
        </Col>
        {orderId && outlet ? (
          <Col xs={24} lg={14}>
            <OrderPanel
              orderId={orderId}
              outletId={outlet.id}
              propertyId={propertyId}
              onClose={() => setOrderId(null)}
            />
          </Col>
        ) : null}
      </Row>
      <Modal
        open={!!opening}
        title={opening?.label}
        onCancel={() => setOpening(null)}
        onOk={() => open.mutate()}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{ loading: open.isPending, disabled: opening?.type === 'ROOM' && !roomId }}
        destroyOnHidden
      >
        <Space direction="vertical" style={{ width: '100%' }}>
          {opening?.type === 'DINE_IN' ? (
            <label>
              {t('floor.covers_label')}{' '}
              <InputNumber
                aria-label={t('floor.covers_label')}
                min={1}
                max={60}
                value={covers}
                onChange={setCovers}
              />
            </label>
          ) : null}
          {opening?.type === 'ROOM' ? (
            <Select
              showSearch
              optionFilterProp="label"
              aria-label={t('floor.room')}
              placeholder={t('floor.room')}
              value={roomId}
              onChange={setRoomId}
              style={{ width: '100%' }}
              options={(rooms.data ?? []).map((r) => ({ value: r.id, label: r.number }))}
            />
          ) : null}
        </Space>
      </Modal>
    </QueryState>
  );
}

// ───────────────────────────── order panel ─────────────────────────────

function OrderPanel({
  orderId,
  outletId,
  propertyId,
  onClose,
}: {
  orderId: string;
  outletId: string;
  propertyId: string;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation('restaurant');
  const lang = i18n.language === 'en' ? 'en' : 'fr';
  const toMessage = useRestaurantError();
  const { message, modal } = AntApp.useApp();
  const { can } = useCan();
  const qc = useQueryClient();
  const [category, setCategory] = useState<string>('ALL');
  const [dialog, setDialog] = useState<
    | { kind: 'discount' }
    | { kind: 'comp'; item: OrderItem }
    | { kind: 'voidLine'; item: OrderItem }
    | { kind: 'voidOrder' }
    | { kind: 'pay' }
    | { kind: 'transfer' }
    | null
  >(null);
  const [modifierFor, setModifierFor] = useState<MenuItem | null>(null);

  const order = useQuery({
    queryKey: [...rKeys.order, orderId],
    queryFn: () => rget<Order>(`/orders/${orderId}`),
  });
  const menu = useQuery({
    queryKey: [...rKeys.menu, outletId],
    queryFn: () => rget<Menu>(`/outlets/${outletId}/menu`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: rKeys.order });
    void qc.invalidateQueries({ queryKey: rKeys.floor });
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const o = order.data;
  const closed = !!o && CLOSED.includes(o.status);

  const add = useMutation({
    mutationFn: (v: {
      item: MenuItem;
      modifiers?: { group: string; code: string }[];
      ack?: boolean;
    }) =>
      rpost<Order>(`/orders/${orderId}/items`, {
        items: [{ menuItemId: v.item.id, qty: 1, modifiers: v.modifiers ?? [] }],
        acknowledgeAllergies: v.ack ?? false,
      }),
    onSuccess: refresh,
    onError: (e, v) => {
      const conflicts = allergyConflictsOf(e);
      if (conflicts.length) confirmAllergy(conflicts, v);
      else fail(e);
    },
  });

  function confirmAllergy(
    conflicts: AllergyConflict[],
    v: { item: MenuItem; modifiers?: { group: string; code: string }[] },
  ) {
    modal.confirm({
      title: t('order.allergyTitle'),
      icon: null,
      okText: t('order.allergyConfirm'),
      cancelText: t('order.allergyCancel'),
      okButtonProps: { danger: true },
      content: (
        <div role="alert">
          <p>{t('order.allergyIntro')}</p>
          <ul>
            {conflicts.map((c, i) => (
              <li key={i}>
                {t('order.allergyLine', {
                  name: c.name,
                  allergen: c.allergenLabel,
                  allergy: c.allergy,
                })}
              </li>
            ))}
          </ul>
        </div>
      ),
      onOk: () => add.mutate({ ...v, ack: true }),
    });
  }

  const send = useMutation({
    mutationFn: () => rpost(`/orders/${orderId}/send`, {}),
    onSuccess: () => {
      void message.success(t('order.sent'));
      refresh();
    },
    onError: fail,
  });
  const simple = useMutation({
    mutationFn: (p: { path: string; body?: unknown }) =>
      rpost<unknown>(`/orders/${orderId}${p.path}`, p.body ?? {}),
    onSuccess: refresh,
    onError: fail,
  });
  const reasoned = useMutation({
    mutationFn: (p: { path: string; body: Record<string, unknown> }) =>
      rpost<unknown>(`/orders/${orderId}${p.path}`, p.body),
    onSuccess: () => {
      setDialog(null);
      refresh();
    },
    onError: fail,
  });

  if (order.isLoading)
    return (
      <QueryState
        loading
        error={false}
        onRetry={() => undefined}
        empty={false}
        emptyText=""
        children={null}
      />
    );
  if (order.isError || !o)
    return (
      <Alert
        type="error"
        showIcon
        message={toMessage(order.error)}
        action={
          <Button size="small" onClick={() => void order.refetch()}>
            {t('retry')}
          </Button>
        }
      />
    );

  const menuItems: MenuItem[] = [
    ...(menu.data?.categories.flatMap((c) => c.items) ?? []),
    ...(menu.data?.uncategorized ?? []),
  ];
  const visible =
    category === 'ALL'
      ? menuItems
      : (menu.data?.categories.find((c) => c.id === category)?.items ?? []);
  const live = o.items.filter((i) => i.status !== 'VOID');
  const pending = live.some((i) => i.status === 'PENDING');
  const allergies = o.guestAlerts?.allergies ?? [];

  const pickItem = (it: MenuItem) =>
    it.modifierGroups.length ? setModifierFor(it) : add.mutate({ item: it });

  return (
    <Card
      size="small"
      title={
        <Space wrap>
          {t('order.title', { number: o.number })}
          <Tag>{t(`order.type.${o.type}`)}</Tag>
          <Tag color={closed ? 'default' : 'blue'}>{t(`order.status.${o.status}`)}</Tag>
          {o.tableNumber ? <Tag>{o.tableNumber}</Tag> : null}
          {o.roomNumber ? (
            <Tag>
              {t('floor.room')} {o.roomNumber}
            </Tag>
          ) : null}
        </Space>
      }
      extra={<Button onClick={onClose}>{t('close')}</Button>}
    >
      {allergies.length > 0 ? (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('order.guestAllergies', { list: allergies.join(', ') })}
        />
      ) : null}
      {!closed ? (
        <>
          <Segmented
            block
            value={category}
            onChange={(v) => setCategory(String(v))}
            options={[
              { value: 'ALL', label: t('menu.all') },
              ...(menu.data?.categories ?? []).map((c) => ({ value: c.id, label: c.name.fr })),
            ]}
            style={{ marginBottom: 8, overflowX: 'auto' }}
          />
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill, minmax(140px, 1fr))',
              gap: 8,
              marginBottom: 16,
              maxHeight: 260,
              overflowY: 'auto',
            }}
          >
            {visible.map((it) => (
              <Button
                key={it.id}
                disabled={!it.available || add.isPending}
                onClick={() => pickItem(it)}
                style={{ height: 'auto', minHeight: 56, whiteSpace: 'normal', textAlign: 'left' }}
                aria-label={it.name.fr}
              >
                <span
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    alignItems: 'flex-start',
                    width: '100%',
                  }}
                >
                  <span style={{ fontWeight: 500 }}>{it.name[lang] ?? it.name.fr}</span>
                  <span>
                    {formatXof(it.effectivePrice, i18n.language)}
                    {it.special ? (
                      <Tag color="gold" style={{ marginLeft: 4 }}>
                        {t('menu.special')}
                      </Tag>
                    ) : null}
                    {!it.available ? (
                      <Tag color="red" style={{ marginLeft: 4 }}>
                        {t('menu.soldOut')}
                      </Tag>
                    ) : null}
                  </span>
                  {it.allergens.length ? (
                    <span style={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
                      {it.allergens.map((a) => (
                        <Tag
                          key={a}
                          color="orange"
                          style={{ margin: 0, fontSize: 11, lineHeight: '16px' }}
                        >
                          {ALLERGEN_LABELS[a as keyof typeof ALLERGEN_LABELS]?.[lang] ?? a}
                        </Tag>
                      ))}
                    </span>
                  ) : null}
                </span>
              </Button>
            ))}
          </div>
        </>
      ) : null}

      {live.length === 0 ? (
        <Empty description={t('order.empty')} />
      ) : (
        <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {o.items.map((i) => (
            <li
              key={i.id}
              style={{
                display: 'flex',
                gap: 8,
                alignItems: 'center',
                flexWrap: 'wrap',
                padding: '6px 0',
                borderBottom: '1px solid rgba(128,128,128,.2)',
                opacity: i.status === 'VOID' ? 0.5 : 1,
              }}
            >
              <div style={{ flex: '1 1 160px' }}>
                <strong>{i.qty} ×</strong> {i.label}
                {i.modifiers.length ? (
                  <div style={{ fontSize: 12 }}>+ {i.modifiers.map((m) => m.name).join(', ')}</div>
                ) : null}
                {i.allergyAlerts.length ? (
                  <Tag color="red">
                    {t('kitchen.allergyAlert')}: {i.allergyAlerts.map((a) => a.allergy).join(', ')}
                  </Tag>
                ) : null}
                {i.isComplimentary ? <Tag color="purple">{t('order.offered')}</Tag> : null}
              </div>
              <Tag color={ITEM_COLORS[i.status]}>{t(`order.item.${i.status}`)}</Tag>
              <span>{formatXof(i.charged, i18n.language)}</span>
              {!closed && i.status !== 'VOID' ? (
                <Space size={4} wrap>
                  {can('restaurant.comps.apply') && !i.isComplimentary ? (
                    <Button size="small" onClick={() => setDialog({ kind: 'comp', item: i })}>
                      {t('order.comp')}
                    </Button>
                  ) : null}
                  <Button
                    size="small"
                    danger
                    onClick={() => setDialog({ kind: 'voidLine', item: i })}
                  >
                    {t('order.voidLine')}
                  </Button>
                  {i.status === 'READY' ? (
                    <Button
                      size="small"
                      onClick={() =>
                        simple.mutate({ path: `/items/${i.id}/status`, body: { status: 'SERVED' } })
                      }
                    >
                      {t('kitchen.served')}
                    </Button>
                  ) : null}
                </Space>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <Flex justify="space-between" align="center" style={{ marginTop: 12 }} wrap gap={8}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          {t('order.total')} : {formatXof(o.total, i18n.language)}
        </Typography.Title>
        {o.discountTotal > 0 ? (
          <Typography.Text type="secondary">
            {t('order.discount', { amount: formatXof(o.discountTotal, i18n.language) })}
          </Typography.Text>
        ) : null}
      </Flex>

      {!closed ? (
        <Flex gap={8} wrap style={{ marginTop: 12 }}>
          <Button
            type="primary"
            disabled={!pending}
            loading={send.isPending}
            onClick={() => send.mutate()}
          >
            {t('order.send')}
          </Button>
          <Button onClick={() => simple.mutate({ path: '/serve' })}>{t('order.serve')}</Button>
          <Button onClick={() => simple.mutate({ path: '/bill' })}>{t('order.bill')}</Button>
          {o.tableId ? (
            <Button onClick={() => setDialog({ kind: 'transfer' })}>{t('order.transfer')}</Button>
          ) : null}
          {can('restaurant.discounts.apply') ? (
            <Button onClick={() => setDialog({ kind: 'discount' })}>
              {t('order.discountAction')}
            </Button>
          ) : null}
          {can('pos.pay') ? (
            <Button
              type="primary"
              disabled={live.length === 0 || pending}
              onClick={() => setDialog({ kind: 'pay' })}
            >
              {t('order.pay')}
            </Button>
          ) : null}
          {can('folio.charge_room') && (o.type === 'ROOM' || o.guestId) ? (
            <Button
              disabled={live.length === 0 || pending}
              loading={simple.isPending}
              onClick={() => simple.mutate({ path: '/room-charge' })}
            >
              {t('order.roomCharge')}
            </Button>
          ) : null}
          {can('pos.void') ? (
            <Button danger onClick={() => setDialog({ kind: 'voidOrder' })}>
              {t('order.voidOrder')}
            </Button>
          ) : null}
        </Flex>
      ) : can('pos.void') && o.status !== 'VOID' ? (
        <Flex gap={8} style={{ marginTop: 12 }}>
          <Button danger onClick={() => setDialog({ kind: 'voidOrder' })}>
            {t('order.voidOrder')}
          </Button>
        </Flex>
      ) : null}

      <DiscountDialog
        open={dialog?.kind === 'discount'}
        items={live}
        loading={reasoned.isPending}
        onCancel={() => setDialog(null)}
        onSubmit={(body) => reasoned.mutate({ path: '/discount', body })}
      />
      <ReasonModal
        open={dialog?.kind === 'comp'}
        title={t('order.comp')}
        loading={reasoned.isPending}
        onCancel={() => setDialog(null)}
        onOk={(reason) =>
          dialog?.kind === 'comp' &&
          reasoned.mutate({ path: `/items/${dialog.item.id}/comp`, body: { reason } })
        }
      />
      <ReasonModal
        open={dialog?.kind === 'voidLine'}
        title={t('order.voidLine')}
        loading={reasoned.isPending}
        onCancel={() => setDialog(null)}
        onOk={(reason) =>
          dialog?.kind === 'voidLine' &&
          reasoned.mutate({ path: `/items/${dialog.item.id}/void`, body: { reason } })
        }
      />
      <ReasonModal
        open={dialog?.kind === 'voidOrder'}
        title={t('order.voidOrder')}
        loading={reasoned.isPending}
        onCancel={() => setDialog(null)}
        onOk={(reason) => reasoned.mutate({ path: '/void', body: { reason } })}
      />
      <PayDialog
        open={dialog?.kind === 'pay'}
        order={o}
        onCancel={() => setDialog(null)}
        onDone={() => {
          setDialog(null);
          refresh();
        }}
      />
      <TransferDialog
        open={dialog?.kind === 'transfer'}
        outletId={outletId}
        propertyId={propertyId}
        onCancel={() => setDialog(null)}
        onSubmit={(tableId) => reasoned.mutate({ path: '/transfer', body: { tableId } })}
      />
      <ModifierDialog
        item={modifierFor}
        onCancel={() => setModifierFor(null)}
        onSubmit={(modifiers) => {
          if (modifierFor) add.mutate({ item: modifierFor, modifiers });
          setModifierFor(null);
        }}
      />
    </Card>
  );
}

function DiscountDialog({
  open,
  items,
  loading,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  items: OrderItem[];
  loading: boolean;
  onCancel: () => void;
  onSubmit: (body: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation('restaurant');
  const [mode, setMode] = useState<'percent' | 'amount'>('percent');
  const [value, setValue] = useState<number | null>(10);
  const [itemId, setItemId] = useState<string | undefined>();
  return (
    <ReasonModal
      open={open}
      title={t('order.discountAction')}
      loading={loading}
      onCancel={onCancel}
      extraValid={!!value && value > 0}
      onOk={(reason) => onSubmit({ reason, [mode]: value, ...(itemId ? { itemId } : {}) })}
    >
      <Radio.Group value={mode} onChange={(e) => setMode(e.target.value)}>
        <Radio value="percent">{t('order.percent')}</Radio>
        <Radio value="amount">{t('order.amount')}</Radio>
      </Radio.Group>
      <InputNumber
        aria-label={mode === 'percent' ? t('order.percent') : t('order.amount')}
        min={1}
        max={mode === 'percent' ? 100 : undefined}
        value={value}
        onChange={setValue}
        style={{ width: '100%' }}
      />
      <Select
        allowClear
        aria-label={t('order.scope')}
        placeholder={t('order.wholeOrder')}
        value={itemId}
        onChange={setItemId}
        style={{ width: '100%' }}
        options={items.map((i) => ({ value: i.id, label: `${i.qty} × ${i.label}` }))}
      />
    </ReasonModal>
  );
}

function PayDialog({
  open,
  order,
  onCancel,
  onDone,
}: {
  open: boolean;
  order: Order;
  onCancel: () => void;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const [method, setMethod] = useState<(typeof PAY_METHODS)[number]>('CASH');
  const [amount, setAmount] = useState<number | null>(null);
  const [invoice, setInvoice] = useState(false);
  const pay = useMutation({
    mutationFn: () =>
      rpost<{ remaining: number; order: Order }>(
        `/orders/${order.id}/pay`,
        {
          payments: [
            {
              method,
              amount: amount ?? order.total,
              ...(method === 'LOYALTY_POINTS' && order.guestId ? { guestId: order.guestId } : {}),
            },
          ],
          invoice,
        },
        { 'Idempotency-Key': `${order.id}-${method}-${amount ?? order.total}-${Date.now()}` },
      ),
    onSuccess: (r) => {
      void message.success(
        r.remaining > 0
          ? t('order.payRemaining', { amount: formatXof(r.remaining, i18n.language) })
          : t('order.paid'),
      );
      setAmount(null);
      onDone();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open={open}
      title={t('order.pay')}
      onCancel={onCancel}
      onOk={() => pay.mutate()}
      okText={t('order.pay')}
      cancelText={t('cancel')}
      okButtonProps={{ loading: pay.isPending }}
      destroyOnHidden
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        <Typography.Text strong>
          {t('order.total')} : {formatXof(order.total, i18n.language)}
        </Typography.Text>
        <Select
          aria-label={t('order.payMethod')}
          value={method}
          onChange={setMethod}
          style={{ width: '100%' }}
          options={PAY_METHODS.filter((m) => m !== 'LOYALTY_POINTS' || order.guestId).map((m) => ({
            value: m,
            label: t(`pay.${m}`),
          }))}
        />
        <InputNumber
          aria-label={t('order.payAmount')}
          min={1}
          max={order.total}
          value={amount ?? order.total}
          onChange={setAmount}
          style={{ width: '100%' }}
        />
        {can('invoices.issue') ? (
          <Checkbox checked={invoice} onChange={(e) => setInvoice(e.target.checked)}>
            {t('order.payInvoice')}
          </Checkbox>
        ) : null}
      </Space>
    </Modal>
  );
}

function TransferDialog({
  open,
  outletId,
  propertyId: _propertyId,
  onCancel,
  onSubmit,
}: {
  open: boolean;
  outletId: string;
  propertyId: string;
  onCancel: () => void;
  onSubmit: (tableId: string) => void;
}) {
  const { t } = useTranslation('restaurant');
  const [tableId, setTableId] = useState<string | undefined>();
  const floor = useQuery({
    queryKey: [...rKeys.floor, outletId],
    queryFn: () => rget<Floor>(`/outlets/${outletId}/floor`),
    enabled: open,
  });
  return (
    <Modal
      open={open}
      title={t('order.transfer')}
      onCancel={onCancel}
      onOk={() => tableId && onSubmit(tableId)}
      okText={t('confirm')}
      cancelText={t('cancel')}
      okButtonProps={{ disabled: !tableId }}
      destroyOnHidden
    >
      <Select
        aria-label={t('order.tableTo')}
        placeholder={t('order.tableTo')}
        value={tableId}
        onChange={setTableId}
        style={{ width: '100%' }}
        options={(floor.data?.tables ?? [])
          .filter((tb) => tb.status === 'FREE')
          .map((tb) => ({ value: tb.id, label: `${tb.number} (${tb.capacity})` }))}
      />
    </Modal>
  );
}

function ModifierDialog({
  item,
  onCancel,
  onSubmit,
}: {
  item: MenuItem | null;
  onCancel: () => void;
  onSubmit: (m: { group: string; code: string }[]) => void;
}) {
  const { t } = useTranslation('restaurant');
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const groups: ModifierGroup[] = item?.modifierGroups ?? [];
  const missing = groups.some((g) => g.required && !(chosen[g.code]?.length ?? 0));
  return (
    <Modal
      open={!!item}
      title={item?.name.fr}
      onCancel={onCancel}
      afterClose={() => setChosen({})}
      onOk={() =>
        onSubmit(
          Object.entries(chosen).flatMap(([group, codes]) =>
            codes.map((code) => ({ group, code })),
          ),
        )
      }
      okText={t('confirm')}
      cancelText={t('cancel')}
      okButtonProps={{ disabled: missing }}
      destroyOnHidden
    >
      <Space direction="vertical" style={{ width: '100%' }}>
        {groups.map((g) => (
          <label key={g.code}>
            {g.name}
            {g.required ? ' *' : ''}
            <Select
              mode={g.multiple ? 'multiple' : undefined}
              allowClear
              aria-label={g.name}
              placeholder={t('order.choose')}
              value={g.multiple ? (chosen[g.code] ?? []) : chosen[g.code]?.[0]}
              onChange={(v) =>
                setChosen({ ...chosen, [g.code]: v ? (Array.isArray(v) ? v : [v]) : [] })
              }
              style={{ width: '100%' }}
              options={g.options.map((o) => ({
                value: o.code,
                label: o.priceDelta ? `${o.name} (+${o.priceDelta})` : o.name,
              }))}
            />
          </label>
        ))}
      </Space>
    </Modal>
  );
}
