import {
  Alert,
  Button,
  Card,
  Col,
  Flex,
  Input,
  Radio,
  Row,
  Skeleton,
  Statistic,
  Table,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EmptyState, PageHeader } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { money } from '../billing/model';
import { useReport } from './api';
import type { Report } from './api';

const TYPES = ['EARN', 'REDEEM', 'EXPIRE', 'ADJUST', 'REVERSAL'] as const;
const today = () => new Date().toISOString().slice(0, 10);

/**
 * Loyalty report for the accounting (doc 07 §4): points in circulation and the liability they
 * represent (points × point value), flows of the period, amount settled with points.
 */
export function LoyaltyReportPage() {
  const { t } = useTranslation('loyalty');
  const toMessage = useApiError();
  const [from, setFrom] = useState(() => `${today().slice(0, 4)}-01-01`);
  const [to, setTo] = useState(today);
  const [groupBy, setGroupBy] = useState<'day' | 'month'>('month');
  const valid = !!from && !!to && from <= to;
  const q = useReport(from, to, groupBy, valid);
  const r: Report | undefined = q.data;
  const cur = r?.program?.currency ?? 'XOF';

  return (
    <>
      <PageHeader title={t('report.title')} subtitle={t('report.subtitle')} />
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <Input
          type="date"
          aria-label={t('report.from')}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          style={{ width: 170 }}
          status={valid ? undefined : 'error'}
        />
        <Input
          type="date"
          aria-label={t('report.to')}
          value={to}
          onChange={(e) => setTo(e.target.value)}
          style={{ width: 170 }}
          status={valid ? undefined : 'error'}
        />
        <Radio.Group
          value={groupBy}
          onChange={(e) => setGroupBy(e.target.value as 'day' | 'month')}
          optionType="button"
          options={[
            { value: 'month', label: t('report.byMonth') },
            { value: 'day', label: t('report.byDay') },
          ]}
        />
      </Flex>
      {q.isLoading ? <Skeleton active paragraph={{ rows: 6 }} /> : null}
      {q.isError ? (
        <Alert
          type="error"
          showIcon
          message={toMessage(q.error)}
          action={
            <Button size="small" onClick={() => void q.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      ) : null}
      {r && !r.program ? (
        <EmptyState title={t('guest.noProgram')} description={t('guest.noProgramHint')} />
      ) : null}
      {r && r.program ? (
        <Flex vertical gap={16}>
          <Row gutter={[16, 16]}>
            <Col xs={24} sm={8}>
              <Card size="small">
                <Statistic
                  title={t('report.outstanding')}
                  value={r.outstanding.points}
                  suffix={t('guest.pts')}
                />
              </Card>
            </Col>
            <Col xs={24} sm={8}>
              <Card size="small">
                <Statistic
                  title={t('report.liability')}
                  value={money(r.outstanding.value, cur)}
                  data-testid="liability"
                />
              </Card>
            </Col>
            <Col xs={24} sm={8}>
              <Card size="small">
                <Statistic
                  title={t('report.redeemedAmount')}
                  value={money(r.redeemedAmount, cur)}
                />
              </Card>
            </Col>
          </Row>
          <Card size="small" title={t('report.flows')}>
            <Table
              size="small"
              rowKey="type"
              pagination={false}
              scroll={{ x: 420 }}
              dataSource={TYPES.map((type) => ({ type, ...r.totals[type] }))}
              columns={[
                {
                  title: t('history.type'),
                  dataIndex: 'type',
                  render: (v: string) => t(`types.${v}`),
                },
                { title: t('report.count'), dataIndex: 'count', align: 'right' },
                { title: t('history.points'), dataIndex: 'points', align: 'right' },
                {
                  title: t('report.value'),
                  dataIndex: 'value',
                  align: 'right',
                  render: (v: number) => money(v, cur),
                },
              ]}
            />
          </Card>
          <Card size="small" title={t('report.series')}>
            <Table
              size="small"
              rowKey="period"
              pagination={false}
              scroll={{ x: 560 }}
              dataSource={r.series}
              locale={{ emptyText: t('report.empty') }}
              columns={[
                { title: t('report.periodCol'), dataIndex: 'period' },
                ...(['earned', 'redeemed', 'expired', 'adjusted', 'reversed'] as const).map(
                  (k) => ({
                    title: t(`report.cols.${k}`),
                    dataIndex: k,
                    align: 'right' as const,
                  }),
                ),
              ]}
            />
          </Card>
          <Card size="small" title={t('report.byTier')}>
            <Table
              size="small"
              rowKey={(x) => x.tierId ?? 'none'}
              pagination={false}
              dataSource={r.byTier}
              columns={[
                {
                  title: t('guest.tier'),
                  dataIndex: 'name',
                  render: (n: string | null) => n ?? t('guest.noTier'),
                },
                { title: t('tiers.members'), dataIndex: 'accounts', align: 'right' },
                { title: t('history.points'), dataIndex: 'points', align: 'right' },
              ]}
            />
          </Card>
        </Flex>
      ) : null}
    </>
  );
}
