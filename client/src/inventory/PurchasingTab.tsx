import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  App as AntApp,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { formatQty, formatXof, iKeys, iget, ipatch, ipost, qs, useInventoryError } from './api';
import type { Page, PoStatus, PurchaseOrder, Supplier } from './api';
import { NoProperty, QueryState, useItems, useWarehouses } from './common';
import { DateInput } from '../components/DateInput';

const PO_COLOR: Record<PoStatus, string> = {
  DRAFT: 'default',
  SENT: 'blue',
  PARTIAL: 'orange',
  RECEIVED: 'green',
  CLOSED: 'green',
  CANCELLED: 'red',
};

/** Suppliers and purchase orders (draft, sent, partially received, closed, cancelled). */
export function PurchasingTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('inventory');
  const [view, setView] = useState<string>('pos');
  if (!propertyId) return <NoProperty />;
  return (
    <>
      <Segmented
        value={view}
        onChange={(v) => setView(String(v))}
        style={{ marginBottom: 16 }}
        options={[
          { value: 'pos', label: t('po.title') },
          { value: 'suppliers', label: t('supplier.title') },
        ]}
      />
      {view === 'pos' ? <PoList propertyId={propertyId} /> : <SupplierList />}
    </>
  );
}

// ───────────────────────────── suppliers ─────────────────────────────

interface SupplierForm {
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  paymentTerms?: string;
  leadTimeDays?: number | null;
}

function SupplierList() {
  const { t } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<Supplier | 'new' | null>(null);
  const [form] = Form.useForm<SupplierForm>();
  const list = useQuery({
    queryKey: iKeys.suppliers,
    queryFn: () => iget<{ items: Supplier[] }>('/suppliers'),
  });
  const save = useMutation({
    mutationFn: (v: SupplierForm) =>
      editing && editing !== 'new' ? ipatch(`/suppliers/${editing.id}`, v) : ipost('/suppliers', v),
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.suppliers });
      setEditing(null);
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const rows = list.data?.items ?? [];
  const manage = can('inventory.purchase_orders.manage');
  return (
    <>
      {manage ? (
        <Button
          type="primary"
          style={{ marginBottom: 12 }}
          onClick={() => {
            form.resetFields();
            setEditing('new');
          }}
        >
          {t('supplier.new')}
        </Button>
      ) : null}
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('supplier.empty')}
      >
        <Table<Supplier>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('supplier.name'), dataIndex: 'name' },
            {
              title: t('supplier.contact'),
              dataIndex: 'contactName',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('supplier.phone'),
              dataIndex: 'phone',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('supplier.terms'),
              dataIndex: 'paymentTerms',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('supplier.leadTime'),
              dataIndex: 'leadTimeDays',
              align: 'right',
              render: (v: number | null) => v ?? '—',
            },
            {
              title: '',
              key: 'e',
              render: (_: unknown, r) =>
                manage ? (
                  <Button
                    size="small"
                    onClick={() => {
                      form.setFieldsValue({
                        name: r.name,
                        contactName: r.contactName ?? undefined,
                        phone: r.phone ?? undefined,
                        email: r.email ?? undefined,
                        paymentTerms: r.paymentTerms ?? undefined,
                        leadTimeDays: r.leadTimeDays,
                      });
                      setEditing(r);
                    }}
                  >
                    {t('edit')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>
      <Modal
        open={!!editing}
        title={editing === 'new' ? t('supplier.new') : t('supplier.edit')}
        onCancel={() => setEditing(null)}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={save.isPending}
        onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="name" label={t('supplier.name')} rules={[{ required: true }]}>
            <Input maxLength={150} />
          </Form.Item>
          <Form.Item name="contactName" label={t('supplier.contact')}>
            <Input maxLength={100} />
          </Form.Item>
          <Form.Item name="phone" label={t('supplier.phone')}>
            <Input maxLength={40} />
          </Form.Item>
          <Form.Item name="email" label={t('supplier.email')}>
            <Input maxLength={254} />
          </Form.Item>
          <Form.Item name="paymentTerms" label={t('supplier.terms')}>
            <Input maxLength={120} />
          </Form.Item>
          <Form.Item name="leadTimeDays" label={t('supplier.leadTime')}>
            <InputNumber min={0} max={365} precision={0} style={{ width: '100%' }} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}

// ───────────────────────────── purchase orders ─────────────────────────────

function PoList({ propertyId }: { propertyId: string }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const { can } = useCan();
  const [status, setStatus] = useState<string | undefined>();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [...iKeys.pos, propertyId, status],
    queryFn: () =>
      iget<Page<PurchaseOrder>>(`/purchase-orders${qs({ propertyId, status, limit: 100 })}`),
  });
  const rows = list.data?.items ?? [];
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        <Select
          aria-label={t('status')}
          placeholder={t('status')}
          allowClear
          value={status}
          onChange={setStatus}
          style={{ minWidth: 160 }}
          options={(['DRAFT', 'SENT', 'PARTIAL', 'RECEIVED', 'CLOSED', 'CANCELLED'] as const).map(
            (s) => ({
              value: s,
              label: t(`po.status.${s}`),
            }),
          )}
        />
        {can('inventory.purchase_orders.manage') ? (
          <Button type="primary" onClick={() => setCreating(true)}>
            {t('po.new')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('po.empty')}
      >
        <Table<PurchaseOrder>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
          columns={[
            { title: t('po.number'), dataIndex: 'number' },
            { title: t('supplier.name'), dataIndex: 'supplierName' },
            {
              title: t('status'),
              key: 's',
              render: (_: unknown, r) => (
                <Tag color={PO_COLOR[r.status]}>{t(`po.status.${r.status}`)}</Tag>
              ),
            },
            {
              title: t('po.expected'),
              dataIndex: 'expectedAt',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('total'),
              key: 'total',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.total, i18n.language),
            },
          ]}
        />
      </QueryState>
      {creating ? (
        <PoCreateModal propertyId={propertyId} onClose={() => setCreating(false)} />
      ) : null}
      {openId ? <PoDrawer id={openId} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}

interface PoCreateForm {
  supplierId: string;
  warehouseId?: string;
  expectedAt?: string;
  notes?: string;
  lines: { itemId: string; qty: number; unitCost: number }[];
}

function PoCreateModal({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const { t } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const qc = useQueryClient();
  const items = useItems();
  const warehouses = useWarehouses(propertyId);
  const suppliers = useQuery({
    queryKey: iKeys.suppliers,
    queryFn: () => iget<{ items: Supplier[] }>('/suppliers'),
  });
  const [form] = Form.useForm<PoCreateForm>();
  const save = useMutation({
    mutationFn: (v: PoCreateForm) =>
      ipost('/purchase-orders', { ...v, propertyId, expectedAt: v.expectedAt || null }),
    onSuccess: () => {
      void message.success(t('saved'));
      void qc.invalidateQueries({ queryKey: iKeys.pos });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      width={680}
      title={t('po.new')}
      onCancel={onClose}
      okText={t('save')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
    >
      <Form form={form} layout="vertical" initialValues={{ lines: [{}] }}>
        <Flex gap={12} wrap>
          <Form.Item
            name="supplierId"
            label={t('supplier.name')}
            rules={[{ required: true }]}
            style={{ flex: 1, minWidth: 200 }}
          >
            <Select
              options={(suppliers.data?.items ?? [])
                .filter((s) => s.isActive)
                .map((s) => ({ value: s.id, label: s.name }))}
            />
          </Form.Item>
          <Form.Item
            name="warehouseId"
            label={t('po.deliverTo')}
            style={{ flex: 1, minWidth: 180 }}
          >
            <Select
              allowClear
              options={(warehouses.data ?? []).map((w) => ({ value: w.id, label: w.name }))}
            />
          </Form.Item>
          <Form.Item name="expectedAt" label={t('po.expected')} style={{ minWidth: 150 }}>
            <DateInput />
          </Form.Item>
        </Flex>
        <Form.List name="lines">
          {(fields, { add, remove }) => (
            <>
              {fields.map((f) => (
                <Flex key={f.key} gap={8} wrap align="start">
                  <Form.Item
                    name={[f.name, 'itemId']}
                    rules={[{ required: true }]}
                    style={{ flex: 3, minWidth: 200 }}
                  >
                    <Select
                      showSearch
                      optionFilterProp="label"
                      placeholder={t('item.name')}
                      aria-label={t('item.name')}
                      options={(items.data ?? []).map((i) => ({
                        value: i.id,
                        label: `${i.name} (${i.purchaseUnit ?? i.unit})`,
                      }))}
                    />
                  </Form.Item>
                  <Form.Item name={[f.name, 'qty']} rules={[{ required: true }]}>
                    <InputNumber
                      min={0.001}
                      precision={3}
                      placeholder={t('qty')}
                      aria-label={t('qty')}
                    />
                  </Form.Item>
                  <Form.Item name={[f.name, 'unitCost']} rules={[{ required: true }]}>
                    <InputNumber
                      min={0}
                      precision={0}
                      placeholder={t('po.unitCost')}
                      aria-label={t('po.unitCost')}
                      addonAfter="XOF"
                    />
                  </Form.Item>
                  {fields.length > 1 ? (
                    <Button onClick={() => remove(f.name)}>{t('remove')}</Button>
                  ) : null}
                </Flex>
              ))}
              <Button onClick={() => add({})}>{t('po.addLine')}</Button>
            </>
          )}
        </Form.List>
        <Form.Item name="notes" label={t('notes')} style={{ marginTop: 12 }}>
          <Input.TextArea rows={2} maxLength={1000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function PoDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation('inventory');
  const { message, modal } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [receiving, setReceiving] = useState(false);
  const po = useQuery({
    queryKey: [...iKeys.pos, id],
    queryFn: () => iget<PurchaseOrder>(`/purchase-orders/${id}`),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: iKeys.all });
  const act = useMutation({
    mutationFn: ({ path, body }: { path: string; body?: unknown }) =>
      ipost<PurchaseOrder>(`/purchase-orders/${id}/${path}`, body),
    onSuccess: () => {
      void message.success(t('saved'));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const pdf = useMutation({
    mutationFn: () => iget<{ url: string }>(`/purchase-orders/${id}/pdf`),
    onSuccess: (r) => window.open(r.url, '_blank', 'noopener'),
    onError: (e) => void message.error(toMessage(e)),
  });
  const p = po.data;
  const manage = can('inventory.purchase_orders.manage');
  return (
    <Drawer
      open
      width={720}
      onClose={onClose}
      title={p ? `${t('po.order')} ${p.number}` : t('po.order')}
    >
      <QueryState
        loading={po.isLoading}
        error={po.isError}
        errorMessage={po.isError ? toMessage(po.error) : undefined}
        onRetry={() => void po.refetch()}
        empty={!p}
        emptyText={t('po.empty')}
      >
        {p ? (
          <>
            <Descriptions size="small" column={2} style={{ marginBottom: 12 }}>
              <Descriptions.Item label={t('supplier.name')}>{p.supplierName}</Descriptions.Item>
              <Descriptions.Item label={t('status')}>
                <Tag color={PO_COLOR[p.status]}>{t(`po.status.${p.status}`)}</Tag>
              </Descriptions.Item>
              <Descriptions.Item label={t('po.deliverTo')}>
                {p.warehouseName ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('total')}>
                {formatXof(p.total, i18n.language)}
              </Descriptions.Item>
            </Descriptions>
            <Table
              rowKey="id"
              size="small"
              pagination={false}
              dataSource={p.lines}
              scroll={{ x: 'max-content' }}
              columns={[
                { title: t('item.name'), dataIndex: 'itemName' },
                {
                  title: t('po.ordered'),
                  key: 'q',
                  align: 'right',
                  render: (_: unknown, l) => `${formatQty(l.qty, i18n.language)} ${l.unit}`,
                },
                {
                  title: t('po.received'),
                  key: 'r',
                  align: 'right',
                  render: (_: unknown, l) => formatQty(l.receivedQty, i18n.language),
                },
                {
                  title: t('po.unitCost'),
                  key: 'c',
                  align: 'right',
                  render: (_: unknown, l) => formatXof(l.unitCost, i18n.language),
                },
                {
                  title: t('total'),
                  key: 'a',
                  align: 'right',
                  render: (_: unknown, l) => formatXof(l.amount, i18n.language),
                },
              ]}
            />
            <Space wrap style={{ marginTop: 16 }}>
              <Button onClick={() => pdf.mutate()} loading={pdf.isPending}>
                {t('po.pdf')}
              </Button>
              {manage && p.status === 'DRAFT' ? (
                <Button type="primary" onClick={() => act.mutate({ path: 'send' })}>
                  {t('po.send')}
                </Button>
              ) : null}
              {manage && (p.status === 'SENT' || p.status === 'PARTIAL') ? (
                <Button type="primary" onClick={() => setReceiving(true)}>
                  {t('po.receive')}
                </Button>
              ) : null}
              {manage && p.status === 'PARTIAL' ? (
                <Button onClick={() => act.mutate({ path: 'close' })}>{t('po.close')}</Button>
              ) : null}
              {manage && (p.status === 'DRAFT' || p.status === 'SENT') ? (
                <Button
                  danger
                  onClick={() =>
                    modal.confirm({
                      title: t('po.cancelTitle'),
                      okText: t('confirm'),
                      cancelText: t('cancel'),
                      onOk: () =>
                        act.mutateAsync({ path: 'cancel', body: { reason: t('po.cancelReason') } }),
                    })
                  }
                >
                  {t('po.cancel')}
                </Button>
              ) : null}
            </Space>
            {receiving ? (
              <ReceiveModal po={p} onClose={() => setReceiving(false)} onDone={refresh} />
            ) : null}
          </>
        ) : null}
      </QueryState>
    </Drawer>
  );
}

function ReceiveModal({
  po,
  onClose,
  onDone,
}: {
  po: PurchaseOrder;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const warehouses = useWarehouses(po.propertyId);
  const [warehouseId, setWarehouseId] = useState<string | undefined>(po.warehouseId ?? undefined);
  const [reference, setReference] = useState('');
  const [qty, setQty] = useState<Record<string, number>>({});
  const lines = po.lines.filter((l) => l.receivedQty < l.qty);
  const save = useMutation({
    mutationFn: () =>
      ipost(`/purchase-orders/${po.id}/receive`, {
        warehouseId,
        reference: reference || undefined,
        lines: lines
          .filter((l) => (qty[l.id] ?? 0) > 0)
          .map((l) => ({ lineId: l.id, qty: qty[l.id] })),
      }),
    onSuccess: () => {
      void message.success(t('po.receivedOk'));
      onDone();
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open
      title={t('po.receive')}
      onCancel={onClose}
      okText={t('confirm')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      okButtonProps={{ disabled: !warehouseId || !lines.some((l) => (qty[l.id] ?? 0) > 0) }}
      onOk={() => save.mutate()}
    >
      <Flex vertical gap={12}>
        <Select
          aria-label={t('po.deliverTo')}
          placeholder={t('po.deliverTo')}
          value={warehouseId}
          onChange={setWarehouseId}
          options={(warehouses.data ?? [])
            .filter((w) => w.isActive)
            .map((w) => ({ value: w.id, label: w.name }))}
        />
        <Input
          aria-label={t('po.deliveryNote')}
          placeholder={t('po.deliveryNote')}
          value={reference}
          onChange={(e) => setReference(e.target.value)}
          maxLength={100}
        />
        {lines.map((l) => (
          <Flex key={l.id} gap={8} align="center" wrap>
            <span style={{ flex: 1, minWidth: 160 }}>
              {l.itemName} ({t('po.remaining')} {formatQty(l.qty - l.receivedQty, i18n.language)}{' '}
              {l.unit})
            </span>
            <InputNumber
              aria-label={`${t('po.received')} ${l.itemName}`}
              min={0}
              max={l.qty - l.receivedQty}
              precision={3}
              value={qty[l.id] ?? 0}
              onChange={(v) => setQty((q) => ({ ...q, [l.id]: Number(v ?? 0) }))}
            />
          </Flex>
        ))}
      </Flex>
    </Modal>
  );
}
