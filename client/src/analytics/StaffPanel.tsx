import { useQuery } from '@tanstack/react-query';
import { Card, Col, Empty, Flex, Progress, Row, Statistic, Table } from 'antd';
import { useTranslation } from 'react-i18next';

import { aKeys, aget, qs } from './api';
import type { StaffResponse } from './api';
import { BarSeriesChart } from './charts';
import { State } from './common';
import { durationText, money } from './format';

/** Staff performance (OP-103, `analytics.advanced` + `analytics.staff`): punctuality, tasks, sales. */
export function StaffPanel({ propertyId, from, to }: { propertyId: string | null; from: string; to: string }) {
  const { t } = useTranslation('analytics');
  const q = useQuery({
    queryKey: [...aKeys.staff, propertyId, from, to],
    queryFn: () => aget<StaffResponse>(`/staff${qs({ propertyId, from, to })}`),
    enabled: !!propertyId,
  });
  const d = q.data;
  const cur = d?.currency ?? 'XOF';
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} rows={6}>
      {!d ? (
        <Empty description={t('staff.none')} />
      ) : (
        <Flex vertical gap={16}>
          <Row gutter={[16, 12]}>
            <Col xs={12} md={6}>
              <Statistic title={t('staff.employees')} value={d.totals.employees} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title={t('staff.tasksDone')} value={d.totals.tasksDone} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title={t('staff.lateCount')} value={d.totals.lateCount} />
            </Col>
            <Col xs={12} md={6}>
              <Statistic title={t('staff.missedShifts')} value={d.totals.missedShifts} />
            </Col>
          </Row>
          <Card size="small" title={t('staff.byEmployee')}>
            {d.rows.some((r) => r.tasksDone > 0) ? (
              <BarSeriesChart
                label={t('staff.tasksChart')}
                horizontal
                height={Math.max(140, 36 * Math.min(d.rows.length, 12))}
                data={d.rows
                  .filter((r) => r.tasksAssigned > 0)
                  .slice(0, 12)
                  .map((r) => ({ name: r.name, done: r.tasksDone, open: Math.max(0, r.tasksAssigned - r.tasksDone) }))}
                xKey="name"
                stacked
                series={[
                  { key: 'done', label: t('staff.tasksDone') },
                  { key: 'open', label: t('staff.tasksOpen'), reference: true },
                ]}
              />
            ) : null}
            <Table
              size="small"
              rowKey="employeeId"
              pagination={{ pageSize: 15, hideOnSinglePage: true, showSizeChanger: false }}
              scroll={{ x: 'max-content' }}
              dataSource={d.rows}
              locale={{ emptyText: t('staff.none') }}
              columns={[
                { title: t('staff.employee'), dataIndex: 'name' },
                { title: t('staff.department'), dataIndex: 'department', render: (v: string | null) => v ?? '—' },
                { title: t('staff.worked'), align: 'right', render: (_, r) => durationText(r.workedMinutes) },
                { title: t('staff.punctuality'), render: (_, r) => <Progress percent={Math.round(r.punctualityPct)} size="small" style={{ minWidth: 90 }} /> },
                { title: t('staff.lateCount'), dataIndex: 'lateCount', align: 'right' },
                { title: t('staff.overtime'), align: 'right', render: (_, r) => durationText(r.overtimeMinutes) },
                { title: t('staff.tasksDone'), align: 'right', render: (_, r) => `${r.tasksDone} / ${r.tasksAssigned}` },
                { title: t('staff.onTime'), align: 'right', render: (_, r) => `${Math.round(r.tasksOnTimePct)} %` },
              ]}
            />
          </Card>
          <Row gutter={[16, 16]}>
            {d.waiters ? (
              <Col xs={24} lg={12}>
                <Card size="small" title={t('staff.waiters')}>
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    dataSource={d.waiters}
                    locale={{ emptyText: t('staff.none') }}
                    columns={[
                      { title: t('staff.employee'), dataIndex: 'name' },
                      { title: t('departments.orders'), dataIndex: 'orders', align: 'right' },
                      { title: t('departments.covers'), dataIndex: 'covers', align: 'right' },
                      { title: t('departments.averageTicket'), align: 'right', render: (_, r) => money(r.averageTicket, cur) },
                      { title: t('departments.revenue'), align: 'right', render: (_, r) => money(r.revenue, cur) },
                    ]}
                  />
                </Card>
              </Col>
            ) : null}
            {d.practitioners ? (
              <Col xs={24} lg={12}>
                <Card size="small" title={t('staff.practitioners')}>
                  <Table
                    size="small"
                    rowKey="id"
                    pagination={false}
                    scroll={{ x: 'max-content' }}
                    dataSource={d.practitioners}
                    locale={{ emptyText: t('staff.none') }}
                    columns={[
                      { title: t('staff.employee'), dataIndex: 'name' },
                      { title: t('departments.appointments'), dataIndex: 'appointments', align: 'right' },
                      { title: t('departments.revenue'), align: 'right', render: (_, r) => money(r.revenue, cur) },
                    ]}
                  />
                </Card>
              </Col>
            ) : null}
          </Row>
        </Flex>
      )}
    </State>
  );
}
