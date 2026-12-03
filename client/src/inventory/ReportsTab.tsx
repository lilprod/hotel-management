import { useQuery } from '@tanstack/react-query';
import { Card, Col, Flex, Input, Row, Statistic, Table, Tag } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { formatQty, formatXof, iKeys, iget, qs, todayLocal, useInventoryError } from './api';
import type {
  ConsumptionReport,
  FoodCostReport,
  LossesReport,
  MovementsReport,
  Valuation,
} from './api';
import { NoProperty, QueryState } from './common';

/** Stock value, movements, consumption per department, losses and restaurant food cost. */
export function ReportsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('inventory');
  const toMessage = useInventoryError();
  const [from, setFrom] = useState(todayLocal().slice(0, 8) + '01');
  const [to, setTo] = useState(todayLocal());
  const period = qs({ propertyId, from, to });
  const enabled = !!propertyId && from <= to;
  const valuation = useQuery({
    queryKey: [...iKeys.reports, 'valuation', propertyId],
    queryFn: () => iget<Valuation>(`/reports/valuation${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const movements = useQuery({
    queryKey: [...iKeys.reports, 'movements', propertyId, from, to],
    queryFn: () => iget<MovementsReport>(`/reports/movements${period}`),
    enabled,
  });
  const consumption = useQuery({
    queryKey: [...iKeys.reports, 'consumption', propertyId, from, to],
    queryFn: () => iget<ConsumptionReport>(`/reports/consumption${period}`),
    enabled,
  });
  const losses = useQuery({
    queryKey: [...iKeys.reports, 'losses', propertyId, from, to],
    queryFn: () => iget<LossesReport>(`/reports/losses${period}`),
    enabled,
  });
  const foodCost = useQuery({
    queryKey: [...iKeys.reports, 'food-cost', propertyId, from, to],
    queryFn: () => iget<FoodCostReport>(`/reports/food-cost${period}`),
    enabled,
  });
  if (!propertyId) return <NoProperty />;
  const v = valuation.data;
  return (
    <>
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <label>
          {t('report.from')}{' '}
          <Input
            type="date"
            aria-label={t('report.from')}
            value={from}
            onChange={(e) => e.target.value && setFrom(e.target.value)}
            style={{ width: 160 }}
          />
        </label>
        <label>
          {t('report.to')}{' '}
          <Input
            type="date"
            aria-label={t('report.to')}
            value={to}
            onChange={(e) => e.target.value && setTo(e.target.value)}
            style={{ width: 160 }}
          />
        </label>
      </Flex>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('report.valuation')}>
            <QueryState
              loading={valuation.isLoading}
              error={valuation.isError}
              errorMessage={valuation.isError ? toMessage(valuation.error) : undefined}
              onRetry={() => void valuation.refetch()}
              empty={!v || v.items.length === 0}
              emptyText={t('report.empty')}
            >
              {v ? (
                <>
                  <Statistic
                    title={t('total')}
                    value={formatXof(v.total, i18n.language)}
                    style={{ marginBottom: 8 }}
                  />
                  <Table
                    rowKey="warehouseId"
                    size="small"
                    pagination={false}
                    dataSource={v.items}
                    columns={[
                      { title: t('store'), dataIndex: 'name' },
                      { title: t('report.references'), dataIndex: 'items', align: 'right' },
                      {
                        title: t('value'),
                        key: 'v',
                        align: 'right',
                        render: (_: unknown, r) => formatXof(r.value, i18n.language),
                      },
                    ]}
                  />
                </>
              ) : null}
            </QueryState>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('report.movements')}>
            <QueryState
              loading={movements.isLoading}
              error={movements.isError}
              errorMessage={movements.isError ? toMessage(movements.error) : undefined}
              onRetry={() => void movements.refetch()}
              empty={!movements.data || movements.data.movements === 0}
              emptyText={t('report.empty')}
            >
              <Table
                rowKey="type"
                size="small"
                pagination={false}
                dataSource={movements.data?.byType ?? []}
                columns={[
                  {
                    title: t('typeLabel'),
                    key: 't',
                    render: (_: unknown, r) => (
                      <Tag>{t(`type.${r.type}`, { defaultValue: r.type })}</Tag>
                    ),
                  },
                  { title: t('report.count'), dataIndex: 'count', align: 'right' },
                  {
                    title: t('value'),
                    key: 'v',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.value, i18n.language),
                  },
                ]}
              />
            </QueryState>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('report.consumption')}>
            <QueryState
              loading={consumption.isLoading}
              error={consumption.isError}
              errorMessage={consumption.isError ? toMessage(consumption.error) : undefined}
              onRetry={() => void consumption.refetch()}
              empty={!consumption.data || consumption.data.items.length === 0}
              emptyText={t('report.empty')}
            >
              <Table
                rowKey="code"
                size="small"
                pagination={false}
                dataSource={consumption.data?.items ?? []}
                columns={[
                  {
                    title: t('report.department'),
                    key: 'd',
                    render: (_: unknown, r) =>
                      r.code === 'NONE' ? t('report.noDepartment') : r.name,
                  },
                  {
                    title: t('value'),
                    key: 'v',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.value, i18n.language),
                  },
                ]}
                expandable={{
                  expandedRowRender: (r) =>
                    r.items.map((i) => (
                      <div key={i.itemId}>
                        {i.name} : {formatQty(i.qty, i18n.language)} {i.unit} ·{' '}
                        {formatXof(i.value, i18n.language)}
                      </div>
                    )),
                }}
              />
            </QueryState>
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title={t('report.losses')}>
            <QueryState
              loading={losses.isLoading}
              error={losses.isError}
              errorMessage={losses.isError ? toMessage(losses.error) : undefined}
              onRetry={() => void losses.refetch()}
              empty={!losses.data || losses.data.items.length === 0}
              emptyText={t('report.empty')}
            >
              <Table
                rowKey="id"
                size="small"
                pagination={false}
                dataSource={losses.data?.items ?? []}
                scroll={{ x: 'max-content' }}
                columns={[
                  { title: t('item.name'), dataIndex: 'itemName' },
                  {
                    title: t('qty'),
                    key: 'q',
                    align: 'right',
                    render: (_: unknown, r) => `${formatQty(r.qty, i18n.language)} ${r.unit}`,
                  },
                  {
                    title: t('value'),
                    key: 'v',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.value, i18n.language),
                  },
                  {
                    title: t('reason'),
                    dataIndex: 'reason',
                    render: (x: string | null) => x ?? '—',
                  },
                ]}
              />
            </QueryState>
          </Card>
        </Col>
        <Col xs={24}>
          <Card size="small" title={t('report.foodCost')}>
            <QueryState
              loading={foodCost.isLoading}
              error={foodCost.isError}
              errorMessage={foodCost.isError ? toMessage(foodCost.error) : undefined}
              onRetry={() => void foodCost.refetch()}
              empty={!foodCost.data || foodCost.data.items.length === 0}
              emptyText={t('report.noFoodCost')}
            >
              <Table
                rowKey="menuItemId"
                size="small"
                pagination={false}
                dataSource={foodCost.data?.items ?? []}
                scroll={{ x: 'max-content' }}
                columns={[
                  { title: t('recipe.dishes'), dataIndex: 'name' },
                  { title: t('report.portions'), dataIndex: 'portions', align: 'right' },
                  {
                    title: t('recipe.portionCost'),
                    key: 'pc',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.portionCost, i18n.language),
                  },
                  {
                    title: t('report.sales'),
                    key: 's',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.sales, i18n.language),
                  },
                  {
                    title: t('report.cost'),
                    key: 'c',
                    align: 'right',
                    render: (_: unknown, r) => formatXof(r.cost, i18n.language),
                  },
                  {
                    title: t('report.foodCostPct'),
                    key: 'p',
                    align: 'right',
                    render: (_: unknown, r) =>
                      r.foodCostPct === null ? (
                        '—'
                      ) : (
                        <Tag color={r.foodCostPct > 40 ? 'orange' : 'green'}>{r.foodCostPct} %</Tag>
                      ),
                  },
                ]}
              />
            </QueryState>
          </Card>
        </Col>
      </Row>
    </>
  );
}
