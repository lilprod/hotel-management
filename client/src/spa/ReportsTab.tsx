import { useQuery } from '@tanstack/react-query';
import { Card, Col, Input, Progress, Row, Space, Statistic, Table } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { qs, sKeys, sget } from './api';
import type { OccupancyReport, RevenueReport } from './api';
import { NoProperty, QueryState, addDays, money, today } from './common';

/** Spa reports: revenue by therapist / treatment / day and occupancy of therapists and rooms. */
export function ReportsTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('spa');
  const [from, setFrom] = useState(addDays(today(), -30));
  const [to, setTo] = useState(today());
  const revenue = useQuery({
    queryKey: [...sKeys.reports, 'revenue', propertyId, from, to],
    queryFn: () => sget<RevenueReport>(`/reports/revenue${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  const occupancy = useQuery({
    queryKey: [...sKeys.reports, 'occupancy', propertyId, from, to],
    queryFn: () => sget<OccupancyReport>(`/reports/occupancy${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  if (!propertyId) return <NoProperty />;
  const r = revenue.data;
  const o = occupancy.data;
  const max = Math.max(1, ...(r?.byDay.map((d) => d.revenue) ?? [1]));
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input type="date" aria-label={t('from')} value={from} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        <Input type="date" aria-label={t('to')} value={to} onChange={(e) => e.target.value && setTo(e.target.value)} />
      </Space>
      <QueryState
        loading={revenue.isLoading}
        error={revenue.error}
        onRetry={() => void revenue.refetch()}
        empty={false}
        emptyText=""
      >
        {r ? (
          <>
            <Row gutter={[16, 16]}>
              <Col xs={12} md={6}>
                <Statistic title={t('reports.total')} value={money(r.total, r.currency)} />
              </Col>
              <Col xs={12} md={6}>
                <Statistic title={t('reports.treatments')} value={money(r.treatments, r.currency)} />
              </Col>
              <Col xs={12} md={6}>
                <Statistic title={t('reports.fees')} value={money(r.fees, r.currency)} />
              </Col>
              <Col xs={12} md={6}>
                <Statistic title={t('reports.completed')} value={r.completed} />
              </Col>
            </Row>
            <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
              <Col xs={24} md={12}>
                <Card size="small" title={t('reports.byTherapist')}>
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={r.byTherapist}
                    columns={[
                      { title: t('therapist'), dataIndex: 'name' },
                      { title: t('reports.count'), dataIndex: 'count', align: 'right' },
                      { title: t('reports.revenue'), align: 'right', render: (_, x) => money(x.revenue, r.currency) },
                    ]}
                  />
                </Card>
              </Col>
              <Col xs={24} md={12}>
                <Card size="small" title={t('reports.byService')}>
                  <Table
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={r.byService}
                    columns={[
                      { title: t('service'), dataIndex: 'name' },
                      { title: t('reports.count'), dataIndex: 'count', align: 'right' },
                      { title: t('reports.revenue'), align: 'right', render: (_, x) => money(x.revenue, r.currency) },
                    ]}
                  />
                </Card>
              </Col>
            </Row>
            <Card size="small" title={t('reports.byDay')} style={{ marginTop: 16 }}>
              <div role="img" aria-label={t('reports.byDay')} style={{ display: 'flex', alignItems: 'flex-end', gap: 2, height: 120, overflowX: 'auto' }}>
                {r.byDay.map((d) => (
                  <div
                    key={d.date}
                    title={`${d.date} : ${money(d.revenue, r.currency)}`}
                    style={{ flex: '1 0 6px', minWidth: 6, height: `${(d.revenue / max) * 100}%`, background: '#1677ff', opacity: d.revenue ? 1 : 0.15, minHeight: 2 }}
                  />
                ))}
              </div>
            </Card>
          </>
        ) : null}
      </QueryState>
      <Card size="small" title={t('reports.occupancy')} style={{ marginTop: 16 }}>
        <QueryState
          loading={occupancy.isLoading}
          error={occupancy.error}
          onRetry={() => void occupancy.refetch()}
          empty={!o}
          emptyText=""
        >
          {o ? (
            <Row gutter={[16, 16]}>
              <Col xs={24} md={12}>
                <h4>
                  {t('therapists')} — {o.therapistRate} %
                </h4>
                {o.therapists.map((x) => (
                  <div key={x.id}>
                    {x.name}
                    <Progress percent={x.rate} size="small" />
                  </div>
                ))}
              </Col>
              <Col xs={24} md={12}>
                <h4>
                  {t('rooms')} — {o.roomRate} %
                </h4>
                {o.rooms.map((x) => (
                  <div key={x.id}>
                    {x.name}
                    <Progress percent={x.rate} size="small" />
                  </div>
                ))}
              </Col>
            </Row>
          ) : null}
        </QueryState>
      </Card>
    </>
  );
}
