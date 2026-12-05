import { useQuery } from '@tanstack/react-query';
import { Card, Col, Empty, Flex, Progress, Row, Statistic, Table, Tag } from 'antd';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';

import { aKeys, aget, qs } from './api';
import type { DepartmentKey, DepartmentsResponse } from './api';
import { BarSeriesChart } from './charts';
import { State } from './common';
import { compact, durationText, money, num } from './format';

const pct = (v: number) => <Progress percent={Math.min(100, Math.round(v))} size="small" style={{ minWidth: 90 }} />;

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card size="small" title={title} style={{ breakInside: 'avoid' }}>
      {children}
    </Card>
  );
}

function Stats({ items }: { items: { title: string; value: ReactNode }[] }) {
  const lang = useTranslation('analytics').i18n.language;
  return (
    <Row gutter={[16, 12]} style={{ marginBottom: 12 }}>
      {items.map((i) => (
        <Col key={i.title} xs={12} md={6}>
          <Statistic title={i.title} value={typeof i.value === 'number' ? num(i.value, lang) : (i.value as string)} valueStyle={{ fontSize: 20 }} />
        </Col>
      ))}
    </Row>
  );
}

/**
 * KPI per department (OP-101, `analytics.advanced`). The server only returns the blocks whose module
 * is part of the plan, and a block is drawn only when it comes back.
 */
export function DepartmentsPanel({ propertyId, from, to }: { propertyId: string | null; from: string; to: string }) {
  const { t, i18n } = useTranslation('analytics');
  const lang = i18n.language;
  const q = useQuery({
    queryKey: [...aKeys.departments, propertyId, from, to],
    queryFn: () => aget<DepartmentsResponse>(`/departments${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  const d = q.data;
  const cur = d?.currency ?? 'XOF';
  const has = (k: DepartmentKey) => !!d?.available.includes(k);
  const b = d?.blocks;
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} rows={6}>
      {!d || !d.available.length ? (
        <Empty description={t('departments.none')} />
      ) : (
        <Flex vertical gap={16}>
          {has('restaurant') && b?.restaurant ? (
            <Block title={t('departments.restaurant')}>
              <Stats
                items={[
                  { title: t('departments.covers'), value: b.restaurant.covers },
                  { title: t('departments.averageTicket'), value: money(b.restaurant.averageTicket, cur) },
                  { title: t('departments.revenue'), value: money(b.restaurant.revenue, cur) },
                  { title: t('departments.perCover'), value: money(b.restaurant.revenuePerCover, cur) },
                ]}
              />
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  {b.restaurant.byOutlet.length ? (
                    <BarSeriesChart
                      label={t('departments.byOutlet')}
                      horizontal
                      height={Math.max(120, 44 * b.restaurant.byOutlet.length)}
                      data={b.restaurant.byOutlet.map((o) => ({ name: o.name, revenue: o.revenue }))}
                      xKey="name"
                      series={[{ key: 'revenue', label: t('departments.revenue') }]}
                      yFormat={(v) => compact(v, lang)}
                      tooltipFormat={(v) => money(v, cur)}
                    />
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('departments.noData')} />
                  )}
                </Col>
                <Col xs={24} lg={12}>
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    dataSource={b.restaurant.byWaiter}
                    locale={{ emptyText: t('departments.noData') }}
                    columns={[
                      { title: t('departments.waiter'), dataIndex: 'name' },
                      { title: t('departments.orders'), dataIndex: 'orders', align: 'right' },
                      { title: t('departments.covers'), dataIndex: 'covers', align: 'right' },
                      { title: t('departments.revenue'), align: 'right', render: (_, r) => money(r.revenue, cur) },
                    ]}
                  />
                </Col>
              </Row>
            </Block>
          ) : null}

          {has('spa') && b?.spa ? (
            <Block title={t('departments.spa')}>
              <Stats
                items={[
                  { title: t('departments.appointments'), value: b.spa.appointments },
                  { title: t('departments.revenue'), value: money(b.spa.revenue, cur) },
                  { title: t('departments.practitionerOcc'), value: `${num(b.spa.therapistOccupancyPct, lang)} %` },
                  { title: t('departments.cabinOcc'), value: `${num(b.spa.roomOccupancyPct, lang)} %` },
                ]}
              />
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    dataSource={b.spa.byTherapist}
                    locale={{ emptyText: t('departments.noData') }}
                    columns={[
                      { title: t('departments.practitioner'), dataIndex: 'name' },
                      { title: t('departments.appointments'), dataIndex: 'appointments', align: 'right' },
                      { title: t('departments.occupancy'), render: (_, r) => pct(r.occupancyPct) },
                      { title: t('departments.revenue'), align: 'right', render: (_, r) => money(r.revenue, cur) },
                    ]}
                  />
                </Col>
                <Col xs={24} lg={12}>
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    dataSource={b.spa.rooms}
                    locale={{ emptyText: t('departments.noData') }}
                    columns={[
                      { title: t('departments.cabin'), dataIndex: 'name' },
                      { title: t('departments.occupancy'), render: (_, r) => pct(r.occupancyPct) },
                    ]}
                  />
                </Col>
              </Row>
            </Block>
          ) : null}

          {has('activities') && b?.activities ? (
            <Block title={t('departments.activities')}>
              <Stats
                items={[
                  { title: t('departments.participants'), value: b.activities.participants },
                  { title: t('departments.fillRate'), value: `${num(b.activities.fillRatePct, lang)} %` },
                  { title: t('departments.slots'), value: b.activities.slots },
                  { title: t('departments.revenue'), value: money(b.activities.revenue, cur) },
                ]}
              />
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                scroll={{ x: 'max-content' }}
                dataSource={b.activities.byActivity}
                locale={{ emptyText: t('departments.noData') }}
                columns={[
                  { title: t('departments.activity'), dataIndex: 'name' },
                  { title: t('departments.bookings'), dataIndex: 'bookings', align: 'right' },
                  { title: t('departments.participants'), dataIndex: 'participants', align: 'right' },
                  { title: t('departments.revenue'), align: 'right', render: (_, r) => money(r.revenue, cur) },
                ]}
              />
            </Block>
          ) : null}

          {has('maintenance') && b?.maintenance ? (
            <Block title={t('departments.maintenance')}>
              <Stats
                items={[
                  { title: t('departments.openOrders'), value: b.maintenance.open },
                  { title: t('departments.resolved'), value: b.maintenance.resolved },
                  { title: t('departments.avgResolution'), value: durationText(b.maintenance.avgResolutionMinutes) },
                  { title: t('departments.created'), value: b.maintenance.created },
                ]}
              />
              <Table
                size="small"
                rowKey="priority"
                pagination={false}
                scroll={{ x: 'max-content' }}
                dataSource={b.maintenance.byPriority}
                columns={[
                  {
                    title: t('departments.priority'),
                    dataIndex: 'priority',
                    render: (p: string) => (
                      <Tag color={p === 'URGENT' ? 'red' : p === 'HIGH' ? 'orange' : 'default'}>
                        {i18n.exists(`analytics:priority.${p}`) ? t(`priority.${p}`) : p}
                      </Tag>
                    ),
                  },
                  { title: t('departments.openOrders'), dataIndex: 'open', align: 'right' },
                  { title: t('departments.resolved'), dataIndex: 'resolved', align: 'right' },
                  { title: t('departments.avgResolution'), align: 'right', render: (_, r) => durationText(r.avgResolutionMinutes) },
                ]}
              />
            </Block>
          ) : null}

          {has('housekeeping') && b?.housekeeping ? (
            <Block title={t('departments.housekeeping')}>
              <Stats
                items={[
                  { title: t('departments.roomsCleaned'), value: b.housekeeping.roomsCleaned },
                  { title: t('departments.agents'), value: b.housekeeping.agents },
                  { title: t('departments.perAgent'), value: b.housekeeping.cleanedPerAgent },
                  { title: t('departments.avgDuration'), value: durationText(b.housekeeping.avgMinutes) },
                ]}
              />
              <Row gutter={[16, 16]}>
                <Col xs={24} lg={12}>
                  {b.housekeeping.byAgent.some((a) => a.cleaned > 0) ? (
                    <BarSeriesChart
                      label={t('departments.cleanedPerAgent')}
                      horizontal
                      height={Math.max(120, 40 * b.housekeeping.byAgent.length)}
                      data={b.housekeeping.byAgent.map((a) => ({ name: a.name || t('departments.unassigned'), cleaned: a.cleaned }))}
                      xKey="name"
                      series={[{ key: 'cleaned', label: t('departments.roomsCleaned') }]}
                    />
                  ) : (
                    <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('departments.noData')} />
                  )}
                </Col>
                <Col xs={24} lg={12}>
                  <Table
                    size="small"
                    rowKey={(r) => r.userId ?? 'none'}
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    dataSource={b.housekeeping.byAgent}
                    locale={{ emptyText: t('departments.noData') }}
                    columns={[
                      { title: t('departments.agent'), render: (_, r) => r.name || t('departments.unassigned') },
                      { title: t('departments.roomsCleaned'), dataIndex: 'cleaned', align: 'right' },
                      { title: t('departments.avgDuration'), align: 'right', render: (_, r) => durationText(r.avgMinutes) },
                    ]}
                  />
                </Col>
              </Row>
            </Block>
          ) : null}

          {has('inventory') && b?.inventory ? (
            <Block title={t('departments.inventory')}>
              <Stats
                items={[
                  { title: t('departments.stockValue'), value: money(b.inventory.stockValue, cur) },
                  { title: t('departments.stockOuts'), value: b.inventory.stockOuts },
                  { title: t('departments.belowMinimum'), value: b.inventory.belowMinimum },
                ]}
              />
              <Table
                size="small"
                rowKey="id"
                pagination={false}
                scroll={{ x: 'max-content' }}
                dataSource={b.inventory.alerts}
                locale={{ emptyText: t('departments.noAlerts') }}
                columns={[
                  { title: t('departments.item'), dataIndex: 'name' },
                  { title: 'SKU', dataIndex: 'sku' },
                  { title: t('departments.quantity'), dataIndex: 'qty', align: 'right' },
                  { title: t('departments.minimum'), dataIndex: 'minQty', align: 'right' },
                  {
                    title: '',
                    render: (_, r) =>
                      r.stockOut ? <Tag color="red">{t('departments.stockOut')}</Tag> : <Tag color="orange">{t('departments.low')}</Tag>,
                  },
                ]}
              />
            </Block>
          ) : null}
        </Flex>
      )}
    </State>
  );
}
