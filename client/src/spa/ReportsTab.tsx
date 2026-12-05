import { useQuery } from '@tanstack/react-query';
import { Card, Col, Progress, Row, Space, Statistic, Table } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { qs, sKeys, sget } from './api';
import type { OccupancyReport, RevenueReport } from './api';
import { NoProperty, QueryState, addDays, money, today } from './common';
import { BarSeriesChart } from '../analytics/charts';
import { compact } from '../analytics/format';
import { DateInput } from '../components/DateInput';

/** Spa reports: revenue by therapist / treatment / day and occupancy of therapists and rooms. */
export function ReportsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('spa');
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
  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <DateInput aria-label={t('from')} value={from} onChange={(v: string) => v && setFrom(v)} />
        <DateInput aria-label={t('to')} value={to} onChange={(v: string) => v && setTo(v)} />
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
              <BarSeriesChart
                label={t('reports.byDay')}
                data={r.byDay.map((d) => ({ date: d.date, revenue: d.revenue }))}
                xKey="date"
                xFormat={(v) => v.slice(5)}
                series={[{ key: 'revenue', label: t('reports.revenue') }]}
                yFormat={(v) => compact(v, i18n.language)}
                tooltipFormat={(v) => money(v, r.currency)}
                height={180}
              />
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
