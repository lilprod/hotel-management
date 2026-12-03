import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntApp, Button, Flex, Table, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { formatQty, formatXof, iKeys, iget, ipost, qs, useInventoryError } from './api';
import type { Suggestion } from './api';
import { NoProperty, QueryState } from './common';

/**
 * Reorder suggestions: average daily consumption x lead time + safety stock - available - on
 * order. Every figure is shown so the buyer can read why a quantity is proposed.
 */
export function SuggestionsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('inventory');
  const { message } = AntApp.useApp();
  const toMessage = useInventoryError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [selected, setSelected] = useState<string[]>([]);
  const list = useQuery({
    queryKey: [...iKeys.suggestions, propertyId],
    queryFn: () => iget<{ items: Suggestion[] }>(`/suggestions${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: iKeys.all });
  const run = useMutation({
    mutationFn: () => ipost('/suggestions/run', { propertyId }),
    onSuccess: () => {
      void message.success(t('suggestions.refreshed'));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const toPo = useMutation({
    mutationFn: () =>
      ipost<{ orders: { number: string }[] }>('/suggestions/purchase-order', {
        suggestionIds: selected,
      }),
    onSuccess: (r) => {
      void message.success(t('suggestions.drafted', { count: r.orders.length }));
      setSelected([]);
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const dismiss = useMutation({
    mutationFn: (id: string) => ipost(`/suggestions/${id}/dismiss`),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  if (!propertyId) return <NoProperty />;
  const rows = list.data?.items ?? [];
  const manage = can('inventory.purchase_orders.manage');
  return (
    <>
      <Flex gap={8} wrap style={{ marginBottom: 12 }}>
        {manage ? (
          <>
            <Button onClick={() => run.mutate()} loading={run.isPending}>
              {t('suggestions.refresh')}
            </Button>
            <Button
              type="primary"
              disabled={selected.length === 0}
              loading={toPo.isPending}
              onClick={() => toPo.mutate()}
            >
              {t('suggestions.toPo')}
            </Button>
          </>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={rows.length === 0}
        emptyText={t('suggestions.empty')}
      >
        <Table<Suggestion>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={rows}
          scroll={{ x: 'max-content' }}
          rowSelection={
            manage
              ? { selectedRowKeys: selected, onChange: (keys) => setSelected(keys.map(String)) }
              : undefined
          }
          columns={[
            { title: t('item.name'), dataIndex: 'itemName' },
            { title: t('store'), dataIndex: 'warehouseName' },
            {
              title: t('supplier.name'),
              dataIndex: 'supplierName',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('suggestions.onHand'),
              key: 'cur',
              align: 'right',
              render: (_: unknown, r) => formatQty(r.currentQty, i18n.language),
            },
            {
              title: t('suggestions.avgDaily'),
              key: 'avg',
              align: 'right',
              render: (_: unknown, r) => formatQty(r.avgDaily, i18n.language),
            },
            { title: t('suggestions.lead'), dataIndex: 'leadDays', align: 'right' },
            {
              title: t('suggestions.safety'),
              key: 'sf',
              align: 'right',
              render: (_: unknown, r) => formatQty(r.safetyQty, i18n.language),
            },
            {
              title: t('suggestions.onOrder'),
              key: 'oo',
              align: 'right',
              render: (_: unknown, r) => formatQty(r.onOrderQty, i18n.language),
            },
            {
              title: t('suggestions.suggested'),
              key: 'sg',
              align: 'right',
              render: (_: unknown, r) => (
                <strong>
                  {formatQty(r.suggestedQty, i18n.language)} {r.unit}
                </strong>
              ),
            },
            {
              title: t('suggestions.cost'),
              key: 'cost',
              align: 'right',
              render: (_: unknown, r) => formatXof(r.estimatedCost, i18n.language),
            },
            {
              title: t('suggestions.why'),
              key: 'why',
              render: (_: unknown, r) => (
                <Tag>{t(`suggestions.reason.${r.reason}`, { defaultValue: r.reason })}</Tag>
              ),
            },
            {
              title: '',
              key: 'x',
              render: (_: unknown, r) =>
                manage ? (
                  <Button size="small" onClick={() => dismiss.mutate(r.id)}>
                    {t('suggestions.dismiss')}
                  </Button>
                ) : null,
            },
          ]}
        />
      </QueryState>
    </>
  );
}
