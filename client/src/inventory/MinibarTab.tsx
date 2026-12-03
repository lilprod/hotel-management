import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntApp,
  Button,
  Card,
  Empty,
  Flex,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Select,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { get } from '../reservations/api';
import { formatXof, iKeys, iget, idel, ipatch, ipost, qs, useInventoryError } from './api';
import type { Consumables, MinibarCount, MinibarRoom, MinibarTemplate } from './api';
import { NoProperty, QueryState, useItems } from './common';

/** Minibar (EX-32): standard composition per room type, mobile count by the agent. */
export function MinibarTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('inventory');
  const { can } = useCan();
  if (!propertyId) return <NoProperty />;
  return (
    <>
      {can('inventory.consume') ? <MinibarCountPanel propertyId={propertyId} /> : null}
      {can('inventory.manage') ? (
        <>
          <h3 style={{ marginTop: 24 }}>{t('minibar.setup')}</h3>
          <TemplatesPanel propertyId={propertyId} />
        </>
      ) : null}
    </>
  );
}

// ───────────────────────────── mobile count ─────────────────────────────

/** Rooms to count (mobile first): the agent enters what is left in the fridge. */
export function MinibarCountPanel({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const [room, setRoom] = useState<MinibarRoom | null>(null);
  const rooms = useQuery({
    queryKey: [...iKeys.minibar, 'rooms', propertyId],
    queryFn: () => iget<{ items: MinibarRoom[] }>(`/minibar/rooms${qs({ propertyId })}`),
  });
  const rows = rooms.data?.items ?? [];
  return (
    <>
      <h3>{t('minibar.count')}</h3>
      <QueryState
        loading={rooms.isLoading}
        error={rooms.isError}
        errorMessage={rooms.isError ? toMessage(rooms.error) : undefined}
        onRetry={() => void rooms.refetch()}
        empty={rows.length === 0}
        emptyText={t('minibar.noRooms')}
      >
        <List
          grid={{ gutter: 8, xs: 2, sm: 3, md: 4, lg: 6 }}
          dataSource={rows}
          renderItem={(r) => (
            <List.Item>
              <Button
                block
                style={{ height: 'auto', padding: 8, textAlign: 'left' }}
                disabled={!r.template}
                aria-label={`${t('minibar.room')} ${r.number}`}
                onClick={() => setRoom(r)}
              >
                <div>
                  <strong>{r.number}</strong>{' '}
                  {r.inHouse ? <Tag color="blue">{t('minibar.inHouse')}</Tag> : null}
                </div>
                <small>
                  {r.lastCountAt
                    ? new Date(r.lastCountAt).toLocaleDateString(i18n.language)
                    : t('minibar.never')}
                </small>
              </Button>
            </List.Item>
          )}
        />
      </QueryState>
      {room ? <CountModal room={room} onClose={() => setRoom(null)} /> : null}
    </>
  );
}

function CountModal({ room, onClose }: { room: MinibarRoom; onClose: () => void }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const items = room.template?.items ?? [];
  const [left, setLeft] = useState<Record<string, number>>(() =>
    Object.fromEntries(items.map((i) => [i.itemId, i.qty])),
  );
  const consumed = items.map((i) => ({ ...i, used: i.qty - (left[i.itemId] ?? i.qty) }));
  const amount = consumed.reduce((s, i) => s + i.used * i.price, 0);
  const save = useMutation({
    mutationFn: () =>
      ipost<MinibarCount>('/minibar/counts', {
        roomId: room.roomId,
        lines: items.map((i) => ({ itemId: i.itemId, remaining: left[i.itemId] ?? i.qty })),
      }),
    onSuccess: (c) => {
      void message.success(
        c.totalAmount > 0
          ? t('minibar.billed', { amount: formatXof(c.totalAmount, i18n.language) })
          : t('minibar.nothingBilled'),
      );
      void qc.invalidateQueries({ queryKey: iKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      title={`${t('minibar.room')} ${room.number}`}
      onCancel={onClose}
      okText={t('minibar.submit')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      onOk={() => save.mutate()}
    >
      <p>{room.inHouse ? t('minibar.willBill') : t('minibar.stockOnly')}</p>
      <List
        dataSource={consumed}
        renderItem={(i) => (
          <List.Item
            actions={[
              <InputNumber
                key="n"
                aria-label={`${t('minibar.remaining')} ${i.name}`}
                min={0}
                max={i.qty}
                precision={0}
                inputMode="numeric"
                value={left[i.itemId] ?? i.qty}
                onChange={(v) => setLeft((l) => ({ ...l, [i.itemId]: Number(v ?? i.qty) }))}
              />,
            ]}
          >
            <List.Item.Meta
              title={i.name}
              description={`${t('minibar.standard')} ${i.qty} · ${formatXof(i.price, i18n.language)}`}
            />
            {i.used > 0 ? <Tag color="orange">−{i.used}</Tag> : null}
          </List.Item>
        )}
      />
      <strong>
        {t('minibar.toBill')} : {formatXof(room.inHouse ? amount : 0, i18n.language)}
      </strong>
    </Modal>
  );
}

// ───────────────────────────── set-up ─────────────────────────────

interface TemplateForm {
  name: string;
  roomTypeId?: string | null;
  items: { itemId: string; qty: number; price?: number | null }[];
}

function TemplatesPanel({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const items = useItems();
  const [editing, setEditing] = useState<MinibarTemplate | 'new' | null>(null);
  const [form] = Form.useForm<TemplateForm>();
  const roomTypes = useQuery({
    queryKey: [...iKeys.minibar, 'room-types', propertyId],
    queryFn: () =>
      get<{ items: { id: string; name: string }[] }>(`/lodging/room-types${qs({ propertyId })}`),
  });
  const list = useQuery({
    queryKey: [...iKeys.minibar, 'templates', propertyId],
    queryFn: () => iget<{ items: MinibarTemplate[] }>(`/minibar/templates${qs({ propertyId })}`),
  });
  const save = useMutation({
    mutationFn: (v: TemplateForm) => {
      const body = { ...v, items: v.items.map((i) => ({ ...i, price: i.price ?? undefined })) };
      return editing && editing !== 'new'
        ? ipatch(`/minibar/templates/${editing.id}`, { ...body, roomTypeId: v.roomTypeId ?? null })
        : ipost('/minibar/templates', { ...body, propertyId, roomTypeId: v.roomTypeId ?? null });
    },
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.minibar });
      setEditing(null);
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => idel(`/minibar/templates/${id}`),
    onSuccess: () => void qc.invalidateQueries({ queryKey: iKeys.minibar }),
    onError: (e) => void message.error(toMessage(e)),
  });
  const rows = list.data?.items ?? [];
  const open = (tpl: MinibarTemplate | 'new') => {
    form.resetFields();
    if (tpl === 'new') form.setFieldsValue({ items: [{ qty: 2 }] });
    else
      form.setFieldsValue({
        name: tpl.name,
        roomTypeId: tpl.roomTypeId,
        items: tpl.items.map((i) => ({ itemId: i.itemId, qty: i.qty, price: i.price })),
      });
    setEditing(tpl);
  };
  return (
    <>
      <Button type="primary" style={{ marginBottom: 12 }} onClick={() => open('new')}>
        {t('minibar.newTemplate')}
      </Button>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('minibar.noTemplates')}
      >
        <Table<MinibarTemplate>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('minibar.template'), dataIndex: 'name' },
            {
              title: t('minibar.roomType'),
              key: 'rt',
              render: (_: unknown, r) => r.roomTypeName ?? t('minibar.allTypes'),
            },
            {
              title: t('minibar.composition'),
              key: 'c',
              render: (_: unknown, r) =>
                r.items
                  .map((i) => `${i.qty} × ${i.name} (${formatXof(i.price, i18n.language)})`)
                  .join(', '),
            },
            {
              title: '',
              key: 'a',
              render: (_: unknown, r) => (
                <Flex gap={6}>
                  <Button size="small" onClick={() => open(r)}>
                    {t('edit')}
                  </Button>
                  <Button size="small" danger onClick={() => remove.mutate(r.id)}>
                    {t('remove')}
                  </Button>
                </Flex>
              ),
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!editing}
        width={640}
        title={editing === 'new' ? t('minibar.newTemplate') : t('minibar.editTemplate')}
        onCancel={() => setEditing(null)}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={save.isPending}
        onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      >
        <Form form={form} layout="vertical">
          <Flex gap={12} wrap>
            <Form.Item
              name="name"
              label={t('minibar.template')}
              rules={[{ required: true }]}
              style={{ flex: 1, minWidth: 180 }}
            >
              <Input maxLength={100} />
            </Form.Item>
            <Form.Item
              name="roomTypeId"
              label={t('minibar.roomType')}
              style={{ flex: 1, minWidth: 180 }}
            >
              <Select
                allowClear
                placeholder={t('minibar.allTypes')}
                options={(roomTypes.data?.items ?? []).map((r) => ({ value: r.id, label: r.name }))}
              />
            </Form.Item>
          </Flex>
          <Form.List name="items">
            {(fields, { add, remove: rm }) => (
              <>
                {fields.map((f) => (
                  <Flex key={f.key} gap={8} wrap align="start">
                    <Form.Item
                      name={[f.name, 'itemId']}
                      rules={[{ required: true }]}
                      style={{ flex: 3, minWidth: 180 }}
                    >
                      <Select
                        showSearch
                        optionFilterProp="label"
                        placeholder={t('item.name')}
                        aria-label={t('item.name')}
                        options={(items.data ?? []).map((i) => ({ value: i.id, label: i.name }))}
                      />
                    </Form.Item>
                    <Form.Item name={[f.name, 'qty']} rules={[{ required: true }]}>
                      <InputNumber
                        min={1}
                        max={100}
                        precision={0}
                        placeholder={t('minibar.standard')}
                        aria-label={t('minibar.standard')}
                      />
                    </Form.Item>
                    <Form.Item name={[f.name, 'price']}>
                      <InputNumber
                        min={0}
                        precision={0}
                        placeholder={t('item.salePrice')}
                        aria-label={t('item.salePrice')}
                        addonAfter="XOF"
                      />
                    </Form.Item>
                    {fields.length > 1 ? (
                      <Button onClick={() => rm(f.name)}>{t('remove')}</Button>
                    ) : null}
                  </Flex>
                ))}
                <Button onClick={() => add({ qty: 2 })}>{t('minibar.addItem')}</Button>
              </>
            )}
          </Form.List>
        </Form>
      </Modal>
    </>
  );
}

// ───────────────────────────── housekeeping amenities ─────────────────────────────

/** Simple consumption of amenities from the housekeeping / maintenance stores (mobile view). */
export function ConsumePanel({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const [qty, setQty] = useState<Record<string, number>>({});
  const view = useQuery({
    queryKey: [...iKeys.levels, 'consumables', propertyId],
    queryFn: () => iget<Consumables>(`/consumables${qs({ propertyId })}`),
  });
  const save = useMutation({
    mutationFn: (store: Consumables['items'][number]) =>
      ipost('/movements/consume', {
        warehouseId: store.warehouseId,
        items: store.items
          .filter((i) => (qty[`${store.warehouseId}:${i.id}`] ?? 0) > 0)
          .map((i) => ({ itemId: i.id, qty: qty[`${store.warehouseId}:${i.id}`] })),
      }),
    onSuccess: () => {
      void message.success(t('consume.done'));
      setQty({});
      void qc.invalidateQueries({ queryKey: iKeys.all });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const stores = view.data?.items ?? [];
  return (
    <QueryState
      loading={view.isLoading}
      error={view.isError}
      errorMessage={view.isError ? toMessage(view.error) : undefined}
      onRetry={() => void view.refetch()}
      empty={stores.length === 0 || stores.every((s) => s.items.length === 0)}
      emptyText={t('consume.empty')}
    >
      {stores.map((s) => (
        <Card key={s.warehouseId} size="small" title={s.name} style={{ marginBottom: 12 }}>
          <List
            dataSource={s.items}
            locale={{ emptyText: <Empty description={t('consume.empty')} /> }}
            renderItem={(i) => (
              <List.Item
                actions={[
                  <InputNumber
                    key="q"
                    aria-label={`${t('consume.used')} ${i.name}`}
                    min={0}
                    max={i.qty}
                    precision={0}
                    inputMode="numeric"
                    value={qty[`${s.warehouseId}:${i.id}`] ?? 0}
                    onChange={(v) =>
                      setQty((q) => ({ ...q, [`${s.warehouseId}:${i.id}`]: Number(v ?? 0) }))
                    }
                  />,
                ]}
              >
                <List.Item.Meta
                  title={i.name}
                  description={`${new Intl.NumberFormat(i18n.language).format(i.qty)} ${i.unit}`}
                />
              </List.Item>
            )}
          />
          <Button
            type="primary"
            disabled={!s.items.some((i) => (qty[`${s.warehouseId}:${i.id}`] ?? 0) > 0)}
            loading={save.isPending}
            onClick={() => save.mutate(s)}
          >
            {t('consume.record')}
          </Button>
        </Card>
      ))}
    </QueryState>
  );
}
