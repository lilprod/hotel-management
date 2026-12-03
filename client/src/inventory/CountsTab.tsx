import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntApp, Button, Drawer, Flex, InputNumber, Space, Table, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { formatQty, formatXof, iKeys, iget, ipost, iput, qs, useInventoryError } from './api';
import type { Page, StockCount } from './api';
import { NoProperty, QueryState, WarehouseSelect, useWarehouses } from './common';

const COLOR = {
  DRAFT: 'default',
  IN_PROGRESS: 'blue',
  VALIDATED: 'green',
  CANCELLED: 'red',
} as const;

/** Physical inventories (OP-76): one session per store, counts, valued variances, validation. */
export function CountsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const warehouses = useWarehouses(propertyId);
  const [warehouseId, setWarehouseId] = useState<string | undefined>();
  const [openId, setOpenId] = useState<string | null>(null);
  const list = useQuery({
    queryKey: [...iKeys.counts, propertyId],
    queryFn: () => iget<Page<StockCount>>(`/counts${qs({ propertyId, limit: 50 })}`),
    enabled: !!propertyId,
  });
  const start = useMutation({
    mutationFn: () => ipost<StockCount>('/counts', { warehouseId }),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: iKeys.counts });
      setOpenId(c.id);
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  if (!propertyId) return <NoProperty />;
  const rows = list.data?.items ?? [];
  return (
    <>
      {can('inventory.adjust') ? (
        <Flex gap={8} wrap style={{ marginBottom: 12 }}>
          <WarehouseSelect
            warehouses={warehouses.data ?? []}
            value={warehouseId}
            onChange={setWarehouseId}
          />
          <Button
            type="primary"
            disabled={!warehouseId}
            loading={start.isPending}
            onClick={() => start.mutate()}
          >
            {t('counts.start')}
          </Button>
        </Flex>
      ) : null}
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('counts.empty')}
      >
        <Table<StockCount>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          onRow={(r) => ({ onClick: () => setOpenId(r.id), style: { cursor: 'pointer' } })}
          columns={[
            {
              title: t('date'),
              key: 'd',
              render: (_: unknown, r) => new Date(r.createdAt).toLocaleDateString(i18n.language),
            },
            { title: t('store'), dataIndex: 'warehouseName' },
            {
              title: t('status'),
              key: 's',
              render: (_: unknown, r) => (
                <Tag color={COLOR[r.status]}>{t(`counts.status.${r.status}`)}</Tag>
              ),
            },
            {
              title: t('counts.withVariance'),
              key: 'v',
              align: 'right',
              render: (_: unknown, r) => r.summary.withVariance,
            },
            {
              title: t('counts.varianceValue'),
              key: 'val',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.summary.varianceValue, i18n.language),
            },
          ]}
        />
      </QueryState>
      {openId ? <CountDrawer id={openId} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}

function CountDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [entered, setEntered] = useState<Record<string, number | null>>({});
  const count = useQuery({
    queryKey: [...iKeys.counts, id],
    queryFn: () => iget<StockCount>(`/counts/${id}`),
  });
  const refresh = () => {
    setEntered({});
    void qc.invalidateQueries({ queryKey: iKeys.all });
  };
  const save = useMutation({
    mutationFn: () =>
      iput(`/counts/${id}/lines`, {
        lines: Object.entries(entered)
          .filter(([, v]) => v !== null && v !== undefined)
          .map(([itemId, countedQty]) => ({ itemId, countedQty })),
      }),
    onSuccess: () => {
      void message.success(t('saved'));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const act = useMutation({
    mutationFn: (path: 'validate' | 'cancel') => ipost(`/counts/${id}/${path}`),
    onSuccess: () => {
      void message.success(t('saved'));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const c = count.data;
  const open = c && (c.status === 'DRAFT' || c.status === 'IN_PROGRESS');
  const adjust = can('inventory.adjust');
  return (
    <Drawer
      open
      width={760}
      onClose={onClose}
      title={c ? `${t('counts.title')} — ${c.warehouseName}` : t('counts.title')}
    >
      <QueryState
        loading={count.isLoading}
        error={count.isError}
        errorMessage={count.isError ? toMessage(count.error) : undefined}
        onRetry={() => void count.refetch()}
        empty={!c || c.lines.length === 0}
        emptyText={t('counts.noLines')}
      >
        {c ? (
          <>
            <Table
              rowKey="itemId"
              size="small"
              pagination={false}
              dataSource={c.lines}
              scroll={{ x: 'max-content' }}
              columns={[
                { title: t('item.name'), dataIndex: 'itemName' },
                {
                  title: t('counts.expected'),
                  key: 'e',
                  align: 'right',
                  render: (_: unknown, l) => `${formatQty(l.expectedQty, i18n.language)} ${l.unit}`,
                },
                {
                  title: t('counts.counted'),
                  key: 'c',
                  align: 'right',
                  render: (_: unknown, l) =>
                    open && adjust ? (
                      <InputNumber
                        aria-label={`${t('counts.counted')} ${l.itemName}`}
                        min={0}
                        precision={3}
                        value={entered[l.itemId] ?? l.countedQty}
                        onChange={(v) =>
                          setEntered((e) => ({ ...e, [l.itemId]: v === null ? null : Number(v) }))
                        }
                      />
                    ) : l.countedQty === null ? (
                      '—'
                    ) : (
                      formatQty(l.countedQty, i18n.language)
                    ),
                },
                {
                  title: t('counts.variance'),
                  key: 'v',
                  align: 'right',
                  render: (_: unknown, l) =>
                    l.variance === null ? '—' : formatQty(l.variance, i18n.language),
                },
                {
                  title: t('counts.varianceValue'),
                  key: 'vv',
                  align: 'right',
                  render: (_: unknown, l) =>
                    l.varianceValue === null ? (
                      '—'
                    ) : (
                      <span style={{ color: l.varianceValue < 0 ? '#cf1322' : undefined }}>
                        {formatXof(l.varianceValue, i18n.language)}
                      </span>
                    ),
                },
              ]}
            />
            <p style={{ marginTop: 12 }}>
              <strong>
                {t('counts.varianceValue')} : {formatXof(c.summary.varianceValue, i18n.language)}
              </strong>
            </p>
            {open && adjust ? (
              <Space wrap>
                <Button
                  onClick={() => save.mutate()}
                  loading={save.isPending}
                  disabled={Object.keys(entered).length === 0}
                >
                  {t('counts.save')}
                </Button>
                <Button
                  type="primary"
                  onClick={() => act.mutate('validate')}
                  loading={act.isPending}
                  disabled={Object.keys(entered).length > 0}
                >
                  {t('counts.validate')}
                </Button>
                <Button danger onClick={() => act.mutate('cancel')}>
                  {t('counts.cancel')}
                </Button>
              </Space>
            ) : null}
          </>
        ) : null}
      </QueryState>
    </Drawer>
  );
}
