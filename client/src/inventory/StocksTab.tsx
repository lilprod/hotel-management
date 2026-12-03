import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntApp,
  Button,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Switch,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { formatQty, formatXof, iKeys, iget, ipatch, ipost, qs, useInventoryError } from './api';
import type { Item, Level, Movement, MovementType, Page, Warehouse } from './api';
import { NoProperty, QueryState, WarehouseSelect, useItems, useWarehouses } from './common';

const STATUS_COLOR = { OK: 'green', LOW: 'orange', OUT: 'red' } as const;

type Action = 'entry' | 'loss' | 'exit' | 'adjust' | 'transfer';

/** Stocks: levels per store, items, movement journal, alerts board. */
export function StocksTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('inventory');
  const [view, setView] = useState<string>('levels');
  if (!propertyId) return <NoProperty />;
  return (
    <>
      <Segmented
        value={view}
        onChange={(v) => setView(String(v))}
        style={{ marginBottom: 16 }}
        options={[
          { value: 'levels', label: t('stocks.levels') },
          { value: 'items', label: t('stocks.items') },
          { value: 'movements', label: t('stocks.movements') },
          { value: 'alerts', label: t('stocks.alerts') },
        ]}
      />
      {view === 'levels' ? <LevelsView propertyId={propertyId} /> : null}
      {view === 'items' ? <ItemsView propertyId={propertyId} /> : null}
      {view === 'movements' ? <MovementsView propertyId={propertyId} /> : null}
      {view === 'alerts' ? <AlertsView propertyId={propertyId} /> : null}
    </>
  );
}

// ───────────────────────────── levels ─────────────────────────────

function LevelsView({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const { can } = useCan();
  const warehouses = useWarehouses(propertyId);
  const [warehouseId, setWarehouseId] = useState<string | undefined>();
  const [status, setStatus] = useState<string | undefined>();
  const [q, setQ] = useState('');
  const [action, setAction] = useState<Action | null>(null);
  const levels = useQuery({
    queryKey: [...iKeys.levels, propertyId, warehouseId, status, q],
    queryFn: () =>
      iget<Page<Level> & { totalValue: number }>(
        `/levels${qs({ propertyId, warehouseId, status, q: q || undefined, limit: 200 })}`,
      ),
  });
  const rows = levels.data?.items ?? [];
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <WarehouseSelect
          warehouses={warehouses.data ?? []}
          value={warehouseId}
          onChange={setWarehouseId}
          allowAll
        />
        <Select
          aria-label={t('status')}
          placeholder={t('status')}
          allowClear
          value={status}
          onChange={setStatus}
          style={{ minWidth: 150 }}
          options={(['OK', 'LOW', 'OUT'] as const).map((s) => ({
            value: s,
            label: t(`level.${s}`),
          }))}
        />
        <Input.Search
          aria-label={t('search')}
          placeholder={t('search')}
          allowClear
          onSearch={setQ}
          style={{ maxWidth: 240 }}
        />
        {can('inventory.manage') ? (
          <>
            <Button type="primary" onClick={() => setAction('entry')}>
              {t('action.entry')}
            </Button>
            <Button onClick={() => setAction('transfer')}>{t('action.transfer')}</Button>
            <Button onClick={() => setAction('loss')}>{t('action.loss')}</Button>
          </>
        ) : null}
        {can('inventory.adjust') ? (
          <Button onClick={() => setAction('adjust')}>{t('action.adjust')}</Button>
        ) : null}
      </Flex>
      <QueryState
        loading={levels.isLoading}
        error={levels.isError}
        errorMessage={levels.isError ? toMessage(levels.error) : undefined}
        onRetry={() => void levels.refetch()}
        empty={rows.length === 0}
        emptyText={t('stocks.noLevels')}
      >
        <Table<Level>
          rowKey={(r) => `${r.itemId}:${r.warehouseId}`}
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('item.name'), dataIndex: 'itemName' },
            { title: t('store'), dataIndex: 'warehouseName' },
            {
              title: t('qty'),
              key: 'qty',
              align: 'right',
              render: (_: unknown, r) => `${formatQty(r.qty, i18n.language)} ${r.unit}`,
            },
            {
              title: t('item.minQty'),
              key: 'min',
              align: 'right',
              render: (_: unknown, r) => formatQty(r.minQty, i18n.language),
            },
            {
              title: t('item.avgCost'),
              key: 'cost',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.avgCost, i18n.language),
            },
            {
              title: t('value'),
              key: 'value',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.value, i18n.language),
            },
            {
              title: t('status'),
              key: 'status',
              render: (_: unknown, r) => (
                <Tag color={STATUS_COLOR[r.status]}>{t(`level.${r.status}`)}</Tag>
              ),
            },
          ]}
          summary={() =>
            levels.data ? (
              <Table.Summary.Row>
                <Table.Summary.Cell index={0} colSpan={5}>
                  <strong>{t('total')}</strong>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={5} align="right">
                  <strong>{formatXof(levels.data.totalValue, i18n.language)}</strong>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={6} />
              </Table.Summary.Row>
            ) : null
          }
        />
      </QueryState>
      {action ? (
        <MovementModal
          action={action}
          propertyId={propertyId}
          warehouses={warehouses.data ?? []}
          onClose={() => setAction(null)}
        />
      ) : null}
    </>
  );
}

interface MovementForm {
  warehouseId: string;
  toWarehouseId?: string;
  itemId: string;
  qty: number;
  unitCost?: number;
  reason?: string;
}

/** Entry, loss, outflow, adjustment (counted quantity) and transfer of one item. */
function MovementModal({
  action,
  propertyId: _propertyId,
  warehouses,
  onClose,
}: {
  action: Action;
  propertyId: string;
  warehouses: Warehouse[];
  onClose: () => void;
}) {
  const { t } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const items = useItems();
  const [form] = Form.useForm<MovementForm>();
  const save = useMutation({
    mutationFn: (v: MovementForm) => {
      if (action === 'transfer')
        return ipost('/movements/transfer', {
          fromWarehouseId: v.warehouseId,
          toWarehouseId: v.toWarehouseId,
          items: [{ itemId: v.itemId, qty: v.qty }],
          reason: v.reason,
        });
      if (action === 'adjust')
        return ipost('/movements/adjust', {
          warehouseId: v.warehouseId,
          itemId: v.itemId,
          countedQty: v.qty,
          reason: v.reason,
        });
      return ipost(`/movements/${action}`, {
        warehouseId: v.warehouseId,
        itemId: v.itemId,
        qty: v.qty,
        ...(action === 'entry' ? { unitCost: v.unitCost ?? 0 } : {}),
        reason: v.reason,
      });
    },
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      title={t(`action.${action}`)}
      onCancel={onClose}
      okText={t('save')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
    >
      <Form form={form} layout="vertical">
        <Form.Item
          name="warehouseId"
          label={action === 'transfer' ? t('fromStore') : t('store')}
          rules={[{ required: true }]}
        >
          <Select
            options={warehouses
              .filter((w) => w.isActive)
              .map((w) => ({ value: w.id, label: w.name }))}
          />
        </Form.Item>
        {action === 'transfer' ? (
          <Form.Item name="toWarehouseId" label={t('toStore')} rules={[{ required: true }]}>
            <Select
              options={warehouses
                .filter((w) => w.isActive)
                .map((w) => ({ value: w.id, label: w.name }))}
            />
          </Form.Item>
        ) : null}
        <Form.Item name="itemId" label={t('item.name')} rules={[{ required: true }]}>
          <Select
            showSearch
            optionFilterProp="label"
            options={(items.data ?? []).map((i) => ({
              value: i.id,
              label: `${i.name} (${i.unit})`,
            }))}
          />
        </Form.Item>
        <Form.Item
          name="qty"
          label={action === 'adjust' ? t('countedQty') : t('qty')}
          rules={[{ required: true }]}
        >
          <InputNumber
            min={action === 'adjust' ? 0 : 0.001}
            precision={3}
            style={{ width: '100%' }}
          />
        </Form.Item>
        {action === 'entry' ? (
          <Form.Item name="unitCost" label={t('unitCost')} rules={[{ required: true }]}>
            <InputNumber min={0} precision={0} style={{ width: '100%' }} addonAfter="XOF" />
          </Form.Item>
        ) : null}
        <Form.Item
          name="reason"
          label={t('reason')}
          rules={action === 'entry' || action === 'transfer' ? [] : [{ required: true, min: 3 }]}
        >
          <Input maxLength={300} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

// ───────────────────────────── items ─────────────────────────────

interface ItemForm {
  sku: string;
  name: string;
  unit: string;
  category?: string;
  purchaseUnit?: string;
  purchaseFactor: number;
  consumptionUnit?: string;
  consumptionFactor: number;
  minQty: number;
  reorderQty: number;
  safetyQty: number;
  avgCost?: number;
  salePrice?: number | null;
  supplierId?: string | null;
  leadTimeDays?: number | null;
  isActive?: boolean;
}

function ItemsView({ propertyId: _p }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const { can } = useCan();
  const [q, setQ] = useState('');
  const [editing, setEditing] = useState<Item | 'new' | null>(null);
  const items = useQuery({
    queryKey: [...iKeys.items, 'list', q],
    queryFn: () => iget<Page<Item>>(`/items${qs({ q: q || undefined, limit: 200 })}`),
  });
  const rows = items.data?.items ?? [];
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <Input.Search
          aria-label={t('search')}
          placeholder={t('search')}
          allowClear
          onSearch={setQ}
          style={{ maxWidth: 260 }}
        />
        {can('inventory.manage') ? (
          <Button type="primary" onClick={() => setEditing('new')}>
            {t('item.new')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={items.isLoading}
        error={items.isError}
        errorMessage={items.isError ? toMessage(items.error) : undefined}
        onRetry={() => void items.refetch()}
        empty={rows.length === 0}
        emptyText={t('item.empty')}
      >
        <Table<Item>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('item.sku'), dataIndex: 'sku' },
            { title: t('item.name'), dataIndex: 'name' },
            {
              title: t('item.category'),
              dataIndex: 'category',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('item.units'),
              key: 'units',
              render: (_: unknown, r) =>
                [
                  r.purchaseUnit ? `${r.purchaseUnit} = ${r.purchaseFactor} ${r.unit}` : null,
                  r.consumptionUnit
                    ? `1 ${r.unit} = ${r.consumptionFactor} ${r.consumptionUnit}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ') || r.unit,
            },
            {
              title: t('item.onHand'),
              key: 'onHand',
              align: 'right',
              render: (_: unknown, r) => `${formatQty(r.onHand ?? 0, i18n.language)} ${r.unit}`,
            },
            {
              title: t('item.avgCost'),
              key: 'avg',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.avgCost, i18n.language),
            },
            {
              title: '',
              key: 'edit',
              render: (_: unknown, r) =>
                can('inventory.manage') ? (
                  <Button size="small" onClick={() => setEditing(r)}>
                    {t('edit')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>
      {editing ? (
        <ItemModal item={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />
      ) : null}
    </>
  );
}

function ItemModal({ item, onClose }: { item: Item | null; onClose: () => void }) {
  const { t } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const [form] = Form.useForm<ItemForm>();
  const suppliers = useQuery({
    queryKey: [...iKeys.suppliers, 'pick'],
    queryFn: async () =>
      (await iget<{ items: { id: string; name: string }[] }>('/suppliers')).items,
  });
  const save = useMutation({
    mutationFn: (v: ItemForm) => {
      const body = {
        ...v,
        purchaseUnit: v.purchaseUnit || null,
        consumptionUnit: v.consumptionUnit || null,
        category: v.category || null,
        supplierId: v.supplierId ?? null,
        salePrice: v.salePrice ?? null,
        leadTimeDays: v.leadTimeDays ?? null,
      };
      if (item) {
        const patch: Record<string, unknown> = { ...body };
        delete patch.sku;
        delete patch.avgCost;
        return ipatch(`/items/${item.id}`, patch);
      }
      return ipost('/items', body);
    },
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      width={640}
      title={item ? t('item.edit') : t('item.new')}
      onCancel={onClose}
      okText={t('save')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
    >
      <Form
        form={form}
        layout="vertical"
        initialValues={
          item ?? {
            purchaseFactor: 1,
            consumptionFactor: 1,
            minQty: 0,
            reorderQty: 0,
            safetyQty: 0,
            avgCost: 0,
            isActive: true,
          }
        }
      >
        <Flex gap={12} wrap>
          <Form.Item
            name="sku"
            label={t('item.sku')}
            rules={[{ required: true }]}
            style={{ flex: 1, minWidth: 140 }}
          >
            <Input disabled={!!item} maxLength={40} />
          </Form.Item>
          <Form.Item
            name="name"
            label={t('item.name')}
            rules={[{ required: true }]}
            style={{ flex: 2, minWidth: 200 }}
          >
            <Input maxLength={150} />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          <Form.Item
            name="unit"
            label={t('item.unit')}
            rules={[{ required: true }]}
            style={{ flex: 1, minWidth: 120 }}
          >
            <Input maxLength={20} />
          </Form.Item>
          <Form.Item name="category" label={t('item.category')} style={{ flex: 1, minWidth: 140 }}>
            <Input maxLength={60} />
          </Form.Item>
          <Form.Item name="supplierId" label={t('supplier.one')} style={{ flex: 1, minWidth: 160 }}>
            <Select
              allowClear
              options={(suppliers.data ?? []).map((s) => ({ value: s.id, label: s.name }))}
            />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          <Form.Item
            name="purchaseUnit"
            label={t('item.purchaseUnit')}
            style={{ flex: 1, minWidth: 140 }}
          >
            <Input maxLength={20} />
          </Form.Item>
          <Form.Item
            name="purchaseFactor"
            label={t('item.purchaseFactor')}
            style={{ flex: 1, minWidth: 140 }}
          >
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="consumptionUnit"
            label={t('item.consumptionUnit')}
            style={{ flex: 1, minWidth: 140 }}
          >
            <Input maxLength={20} />
          </Form.Item>
          <Form.Item
            name="consumptionFactor"
            label={t('item.consumptionFactor')}
            style={{ flex: 1, minWidth: 140 }}
          >
            <InputNumber min={1} precision={0} style={{ width: '100%' }} />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          <Form.Item name="minQty" label={t('item.minQty')} style={{ flex: 1, minWidth: 120 }}>
            <InputNumber min={0} precision={3} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="reorderQty"
            label={t('item.reorderQty')}
            style={{ flex: 1, minWidth: 120 }}
          >
            <InputNumber min={0} precision={3} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="safetyQty"
            label={t('item.safetyQty')}
            style={{ flex: 1, minWidth: 120 }}
          >
            <InputNumber min={0} precision={3} style={{ width: '100%' }} />
          </Form.Item>
          <Form.Item
            name="leadTimeDays"
            label={t('item.leadTime')}
            style={{ flex: 1, minWidth: 120 }}
          >
            <InputNumber min={0} precision={0} style={{ width: '100%' }} />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          {!item ? (
            <Form.Item
              name="avgCost"
              label={t('item.openingCost')}
              style={{ flex: 1, minWidth: 140 }}
            >
              <InputNumber min={0} precision={0} style={{ width: '100%' }} addonAfter="XOF" />
            </Form.Item>
          ) : null}
          <Form.Item
            name="salePrice"
            label={t('item.salePrice')}
            style={{ flex: 1, minWidth: 140 }}
          >
            <InputNumber min={0} precision={0} style={{ width: '100%' }} addonAfter="XOF" />
          </Form.Item>
          {item ? (
            <Form.Item name="isActive" label={t('item.active')} valuePropName="checked">
              <Switch />
            </Form.Item>
          ) : null}
        </Flex>
      </Form>
    </Modal>
  );
}

// ───────────────────────────── movements ─────────────────────────────

const TYPE_COLOR: Record<MovementType, string> = {
  IN: 'green',
  OUT: 'volcano',
  TRANSFER: 'blue',
  LOSS: 'red',
  CONSUMPTION: 'gold',
  ADJUST: 'purple',
};

function MovementsView({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const { message } = AntApp.useApp();
  const { can } = useCan();
  const qc = useQueryClient();
  const warehouses = useWarehouses(propertyId);
  const [warehouseId, setWarehouseId] = useState<string | undefined>();
  const [type, setType] = useState<string | undefined>();
  const [reversing, setReversing] = useState<Movement | null>(null);
  const [reason, setReason] = useState('');
  const moves = useQuery({
    queryKey: [...iKeys.movements, propertyId, warehouseId, type],
    queryFn: () =>
      iget<Page<Movement>>(`/movements${qs({ propertyId, warehouseId, type, limit: 100 })}`),
  });
  const reverse = useMutation({
    mutationFn: () => ipost(`/movements/${reversing!.id}/reverse`, { reason }),
    onSuccess: () => {
      void message.success(t('reversed'));
      setReversing(null);
      setReason('');
      void qc.invalidateQueries({ queryKey: iKeys.all });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const rows = moves.data?.items ?? [];
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <WarehouseSelect
          warehouses={warehouses.data ?? []}
          value={warehouseId}
          onChange={setWarehouseId}
          allowAll
        />
        <Select
          aria-label={t('typeLabel')}
          placeholder={t('typeLabel')}
          allowClear
          value={type}
          onChange={setType}
          style={{ minWidth: 160 }}
          options={(['IN', 'OUT', 'TRANSFER', 'LOSS', 'CONSUMPTION', 'ADJUST'] as const).map(
            (m) => ({
              value: m,
              label: t(`type.${m}`),
            }),
          )}
        />
      </Flex>
      <QueryState
        loading={moves.isLoading}
        error={moves.isError}
        errorMessage={moves.isError ? toMessage(moves.error) : undefined}
        onRetry={() => void moves.refetch()}
        empty={rows.length === 0}
        emptyText={t('movement.empty')}
      >
        <Table<Movement>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('date'),
              key: 'date',
              render: (_: unknown, r) => new Date(r.createdAt).toLocaleString(i18n.language),
            },
            {
              title: t('typeLabel'),
              key: 'type',
              render: (_: unknown, r) => (
                <Tag color={TYPE_COLOR[r.type]}>{t(`type.${r.type}`)}</Tag>
              ),
            },
            { title: t('item.name'), dataIndex: 'itemName' },
            { title: t('store'), dataIndex: 'warehouseName' },
            {
              title: t('qty'),
              key: 'qty',
              align: 'right',
              render: (_: unknown, r) =>
                `${r.qty > 0 ? '+' : ''}${formatQty(r.qty, i18n.language)} ${r.unit}`,
            },
            {
              title: t('value'),
              key: 'val',
              align: 'right',
              render: (_: unknown, r) =>
                r.totalCost === null ? '—' : formatXof(r.totalCost, i18n.language),
            },
            { title: t('reason'), dataIndex: 'reason', render: (v: string | null) => v ?? '—' },
            {
              title: '',
              key: 'rev',
              render: (_: unknown, r) =>
                r.reversalOfId ? (
                  <Tag>{t('movement.counterEntry')}</Tag>
                ) : r.reversedById ? (
                  <Tag>{t('movement.reversed')}</Tag>
                ) : can('inventory.adjust') ? (
                  <Button size="small" onClick={() => setReversing(r)}>
                    {t('movement.reverse')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!reversing}
        title={t('movement.reverse')}
        onCancel={() => setReversing(null)}
        okText={t('confirm')}
        cancelText={t('cancel')}
        okButtonProps={{ disabled: reason.trim().length < 3 }}
        confirmLoading={reverse.isPending}
        onOk={() => reverse.mutate()}
      >
        <p>{t('movement.reverseHelp')}</p>
        <Input
          aria-label={t('reasonRequired')}
          placeholder={t('reasonRequired')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </Modal>
    </>
  );
}

// ───────────────────────────── alerts ─────────────────────────────

function AlertsView({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const alerts = useQuery({
    queryKey: [...iKeys.alerts, propertyId],
    queryFn: () => iget<{ items: Level[] }>(`/alerts${qs({ propertyId })}`),
  });
  const rows = alerts.data?.items ?? [];
  return (
    <QueryState
      loading={alerts.isLoading}
      error={alerts.isError}
      errorMessage={alerts.isError ? toMessage(alerts.error) : undefined}
      onRetry={() => void alerts.refetch()}
      empty={rows.length === 0}
      emptyText={t('alerts.empty')}
    >
      <Table<Level>
        rowKey={(r) => `${r.itemId}:${r.warehouseId}`}
        size="small"
        pagination={false}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('item.name'), dataIndex: 'itemName' },
          { title: t('store'), dataIndex: 'warehouseName' },
          {
            title: t('qty'),
            key: 'qty',
            align: 'right',
            render: (_: unknown, r) => `${formatQty(r.qty, i18n.language)} ${r.unit}`,
          },
          {
            title: t('item.minQty'),
            key: 'min',
            align: 'right',
            render: (_: unknown, r) => `${formatQty(r.minQty, i18n.language)} ${r.unit}`,
          },
          {
            title: t('supplier.one'),
            key: 'sup',
            render: (_: unknown, r) => r.supplierName ?? '—',
          },
          {
            title: t('status'),
            key: 's',
            render: (_: unknown, r) => (
              <Tag color={STATUS_COLOR[r.status]}>{t(`level.${r.status}`)}</Tag>
            ),
          },
        ]}
      />
    </QueryState>
  );
}
