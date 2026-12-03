import { useQuery } from '@tanstack/react-query';
import { Card, Col, Flex, Input, Row, Statistic, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useActiveProperty } from '../reservations/property';
import { formatXof, qs, rKeys, rget, todayLocal, useRestaurantError } from './api';
import type { AdjustmentsReport, Bucket, SalesReport } from './api';
import { NoProperty, QueryState } from './common';

function BucketTable({ title, rows }: { title: string; rows: Bucket[] }) {
  const { t, i18n } = useTranslation('restaurant');
  return (
    <Card size="small" title={title} style={{ height: '100%' }}>
      <Table<Bucket>
        rowKey="key"
        size="small"
        pagination={false}
        dataSource={rows}
        scroll={{ x: 'max-content' }}
        columns={[
          { title: t('report.label'), key: 'label', render: (_: unknown, r) => r.label || '—' },
          { title: t('report.orders'), dataIndex: 'orders', align: 'right' },
          { title: t('report.quantity'), dataIndex: 'quantity', align: 'right' },
          {
            title: t('report.amount'),
            key: 'total',
            align: 'right',
            render: (_: unknown, r) => formatXof(r.total, i18n.language),
          },
        ]}
      />
    </Card>
  );
}

/** Sales by outlet, category, waiter and payment mode, plus the discounts / voids journal (OP-54). */
export function ReportsTab() {
  const { t, i18n } = useTranslation('restaurant');
  const toMessage = useRestaurantError();
  const { propertyId } = useActiveProperty();
  const [from, setFrom] = useState(todayLocal());
  const [to, setTo] = useState(todayLocal());

  const sales = useQuery({
    queryKey: [...rKeys.sales, 'sales', propertyId, from, to],
    queryFn: () => rget<SalesReport>(`/reports/sales${qs({ propertyId, from, to })}`),
    enabled: !!propertyId && from <= to,
  });
  const adjustments = useQuery({
    queryKey: [...rKeys.sales, 'adjustments', propertyId, from, to],
    queryFn: () => rget<AdjustmentsReport>(`/reports/adjustments${qs({ propertyId, from, to })}`),
    enabled: !!propertyId && from <= to,
  });

  if (!propertyId) return <NoProperty />;
  const s = sales.data;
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
      <QueryState
        loading={sales.isLoading}
        error={sales.isError}
        errorMessage={sales.isError ? toMessage(sales.error) : undefined}
        onRetry={() => void sales.refetch()}
        empty={!s || s.totals.orders === 0}
        emptyText={t('report.empty')}
      >
        {s ? (
          <>
            <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
              <Col xs={24} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('report.total')}
                    value={formatXof(s.totals.total, i18n.language)}
                  />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic title={t('report.orders')} value={s.totals.orders} />
                </Card>
              </Col>
              <Col xs={12} sm={8}>
                <Card size="small">
                  <Statistic
                    title={t('report.averageTicket')}
                    value={formatXof(s.totals.averageTicket, i18n.language)}
                  />
                </Card>
              </Col>
            </Row>
            <Row gutter={[16, 16]}>
              <Col xs={24} lg={12}>
                <BucketTable title={t('report.byOutlet')} rows={s.byOutlet} />
              </Col>
              <Col xs={24} lg={12}>
                <BucketTable title={t('report.byCategory')} rows={s.byCategory} />
              </Col>
              <Col xs={24} lg={12}>
                <BucketTable title={t('report.byWaiter')} rows={s.byWaiter} />
              </Col>
              <Col xs={24} lg={12}>
                <Card size="small" title={t('report.byPayment')} style={{ height: '100%' }}>
                  <Table
                    rowKey="method"
                    size="small"
                    pagination={false}
                    dataSource={s.byPaymentMode}
                    columns={[
                      {
                        title: t('report.label'),
                        key: 'm',
                        render: (_: unknown, r) => t(`pay.${r.method}`, { defaultValue: r.method }),
                      },
                      { title: t('report.count'), dataIndex: 'count', align: 'right' },
                      {
                        title: t('report.amount'),
                        key: 'a',
                        align: 'right',
                        render: (_: unknown, r) => formatXof(r.amount, i18n.language),
                      },
                    ]}
                  />
                </Card>
              </Col>
              <Col xs={24}>
                <BucketTable title={t('report.byDay')} rows={s.byDay} />
              </Col>
            </Row>
          </>
        ) : null}
      </QueryState>

      <Typography.Title level={4} style={{ marginTop: 24 }}>
        {t('report.adjustments')}
      </Typography.Title>
      <Flex gap={8} wrap style={{ marginBottom: 8 }}>
        {Object.entries(adjustments.data?.summary ?? {}).map(([kind, v]) => (
          <Tag key={kind}>
            {t(`report.kind.${kind}`, { defaultValue: kind })} : {v.count} ·{' '}
            {formatXof(v.amount, i18n.language)}
          </Tag>
        ))}
      </Flex>
      <Table
        rowKey="id"
        size="small"
        pagination={false}
        loading={adjustments.isLoading}
        dataSource={adjustments.data?.items ?? []}
        scroll={{ x: 'max-content' }}
        locale={{ emptyText: t('report.empty') }}
        columns={[
          { title: t('report.date'), dataIndex: 'businessDate' },
          { title: t('report.order'), dataIndex: 'orderNumber' },
          {
            title: t('report.label'),
            key: 'k',
            render: (_: unknown, r) => t(`report.kind.${r.kind}`, { defaultValue: r.kind }),
          },
          {
            title: t('report.amount'),
            key: 'a',
            align: 'right',
            render: (_: unknown, r) => formatXof(r.amount, i18n.language),
          },
          { title: t('report.reason'), dataIndex: 'reason' },
          {
            title: t('report.author'),
            key: 'u',
            render: (_: unknown, r) => r.createdByName ?? '—',
          },
        ]}
      />
    </>
  );
}
