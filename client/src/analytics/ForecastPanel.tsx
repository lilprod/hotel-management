import { useQuery } from '@tanstack/react-query';
import { Alert, Card, Col, Collapse, Empty, Flex, Radio, Row, Statistic, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { aKeys, aget, qs } from './api';
import type { ForecastResponse } from './api';
import { BarSeriesChart } from './charts';
import { State } from './common';
import { bpText, compact, dayText, money, num } from './format';

const HORIZONS = [30, 60, 90] as const;

/**
 * Forecast at 30 / 60 / 90 days (OP-102, `analytics.advanced`). Deterministic: what is on the books
 * (confirmed and checked-in) is shown apart from the projection (expected pick-up from the N-1 level), and pending
 * reservations are never counted in either.
 */
export function ForecastPanel({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('analytics');
  const lang = i18n.language;
  const [horizon, setHorizon] = useState<(typeof HORIZONS)[number]>(90);
  const q = useQuery({
    queryKey: [...aKeys.forecast, propertyId, 90],
    queryFn: () => aget<ForecastResponse>(`/forecast${qs({ propertyId, horizon: 90 })}`),
    enabled: !!propertyId,
  });
  const d = q.data;
  const cur = d?.currency ?? 'XOF';
  const win = d?.windows.find((w) => w.horizon === horizon);
  const days = (d?.days ?? []).slice(0, horizon);
  const chart = days.map((x) => ({
    date: x.date,
    booked: x.otbRooms,
    added: Math.max(0, x.projectedRooms - x.otbRooms),
    pending: x.pendingRooms,
  }));
  const dayLabel = (v: string) => (lang.startsWith('fr') ? `${v.slice(8)}/${v.slice(5, 7)}` : `${v.slice(5, 7)}/${v.slice(8)}`);
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} rows={6}>
      {!d || d.empty || !win ? (
        <Empty description={t('forecast.none')} />
      ) : (
        <Flex vertical gap={16}>
          <Flex justify="space-between" align="center" wrap gap={12}>
            <Radio.Group
              value={horizon}
              onChange={(e) => setHorizon(e.target.value as (typeof HORIZONS)[number])}
              optionType="button"
              buttonStyle="solid"
              aria-label={t('forecast.horizon')}
              options={HORIZONS.map((h) => ({ value: h, label: t('forecast.days', { count: h }) }))}
            />
            <Typography.Text type="secondary">
              {t('forecast.window', { from: dayText(win.from, lang), to: dayText(win.to, lang) })}
            </Typography.Text>
          </Flex>
          <Alert type="info" showIcon message={t('forecast.explain')} />
          <Row gutter={[16, 16]}>
            <Col xs={24} md={12}>
              <Card size="small" title={<Flex gap={8} align="center">{t('forecast.onTheBooks')} <Tag color="blue">{t('forecast.basisBookings')}</Tag></Flex>}>
                <Row gutter={[16, 12]}>
                  <Col xs={12}>
                    <Statistic title={t('kpi.occupancy')} value={bpText(win.otbOccupancyBp, lang)} />
                  </Col>
                  <Col xs={12}>
                    <Statistic title={t('forecast.rooms')} value={`${num(win.otbRooms, lang)} / ${num(win.available, lang)}`} />
                  </Col>
                  <Col xs={24}>
                    <Statistic title={t('forecast.revenue')} value={money(win.otbRevenue, cur)} />
                  </Col>
                </Row>
              </Card>
            </Col>
            <Col xs={24} md={12}>
              <Card size="small" title={<Flex gap={8} align="center">{t('forecast.projection')} <Tag color="purple">{t('forecast.basisProjection')}</Tag></Flex>}>
                <Row gutter={[16, 12]}>
                  <Col xs={12}>
                    <Statistic title={t('kpi.occupancy')} value={bpText(win.projectedOccupancyBp, lang)} />
                  </Col>
                  <Col xs={12}>
                    <Statistic title={t('forecast.rooms')} value={`${num(win.projectedRooms, lang)} / ${num(win.available, lang)}`} />
                  </Col>
                  <Col xs={24}>
                    <Statistic title={t('forecast.revenue')} value={money(win.projectedRevenue, cur)} />
                  </Col>
                </Row>
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('forecast.projectionShare', { pct: bpText(win.projectionShareBp, lang, 0) })}
                </Typography.Text>
              </Card>
            </Col>
          </Row>
          <Alert
            type="warning"
            showIcon
            message={t('forecast.pendingTitle')}
            description={t('forecast.pendingBody', { rooms: win.pendingRooms, revenue: money(win.pendingRevenue, cur) })}
          />
          <Card size="small" title={t('forecast.chart')}>
            <BarSeriesChart
              label={t('forecast.chart')}
              stacked
              data={chart}
              xKey="date"
              xFormat={dayLabel}
              series={[
                { key: 'booked', label: t('forecast.seriesBooked') },
                { key: 'added', label: t('forecast.seriesAdded') },
                { key: 'pending', label: t('forecast.seriesPending'), reference: true },
              ]}
              yFormat={(v) => compact(v, lang)}
              tooltipFormat={(v) => String(v)}
              height={260}
            />
          </Card>
          <Card size="small" title={t('forecast.byDay')}>
            <Table
              size="small"
              rowKey="date"
              pagination={{ pageSize: 14, showSizeChanger: false, hideOnSinglePage: true }}
              scroll={{ x: 'max-content' }}
              dataSource={days}
              columns={[
                { title: t('forecast.date'), dataIndex: 'date', render: (v: string) => dayText(v, lang, 'short') },
                { title: t('forecast.bookedRooms'), dataIndex: 'otbRooms', align: 'right' },
                { title: t('forecast.pendingRooms'), dataIndex: 'pendingRooms', align: 'right' },
                { title: t('forecast.projectedRooms'), dataIndex: 'projectedRooms', align: 'right' },
                { title: t('forecast.available'), dataIndex: 'available', align: 'right' },
                {
                  title: t('forecast.projectedRevenue'),
                  align: 'right',
                  render: (_, r) => money(r.projectedRevenue, cur),
                },
                {
                  title: t('forecast.basis'),
                  render: (_, r) =>
                    r.basis === 'projection' ? <Tag color="purple">{t('forecast.basisProjection')}</Tag> : <Tag color="blue">{t('forecast.basisBookings')}</Tag>,
                },
              ]}
            />
          </Card>
          <Collapse
            size="small"
            items={[
              {
                key: 'method',
                label: t('forecast.methodTitle'),
                children: (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {Object.entries(d.method ?? {}).map(([k, v]) => (
                      <li key={k}>
                        <strong>{t(`forecast.method.${k}`, { defaultValue: k })}</strong> — {v}
                      </li>
                    ))}
                  </ul>
                ),
              },
            ]}
          />
        </Flex>
      )}
    </State>
  );
}
