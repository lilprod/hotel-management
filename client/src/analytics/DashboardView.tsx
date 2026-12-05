import { Card, Col, Empty, Flex, Progress, Row, Select, Statistic, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useCan } from '../auth/useCan';
import { useMeStore } from '../auth/session';
import { usePropertyStore } from '../reservations/property';
import { useDashboardLive, useDashboard } from './api';
import type { Dashboard, Kpi, KpiBlock } from './api';
import { BarSeriesChart, LineSeriesChart } from './charts';
import { Delta, State, UpsellBanner } from './common';
import { bpText, compact, dayText, money, pointsText, rangeText } from './format';

const ALL = 'all';

/** Label of a department code (revenue lines): the translated name when known, else the code. */
function useDeptLabel() {
  const { t, i18n } = useTranslation('analytics');
  return (code: string) => (i18n.exists(`analytics:dept.${code}`) ? t(`dept.${code}`) : code);
}

function PeriodCard({
  title,
  block,
  currency,
  hint,
}: {
  title: string;
  block: KpiBlock;
  currency: string;
  hint: string;
}) {
  const { t, i18n } = useTranslation('analytics');
  const lang = i18n.language;
  const rows: { key: 'occupancy' | 'adr' | 'revpar'; value: string; n1: Var; prev: Var | null }[] = [
    {
      key: 'occupancy',
      value: bpText(block.kpi.occupancyBp, lang),
      n1: { bp: block.n1.variationBp.occupancyPointsBp, points: pointsText(block.n1.variationBp.occupancyPointsBp, lang) },
      prev: block.previous
        ? { bp: block.previous.variationBp.occupancyPointsBp, points: pointsText(block.previous.variationBp.occupancyPointsBp, lang) }
        : null,
    },
    {
      key: 'adr',
      value: money(block.kpi.adr, currency),
      n1: { bp: block.n1.variationBp.adr },
      prev: block.previous ? { bp: block.previous.variationBp.adr } : null,
    },
    {
      key: 'revpar',
      value: money(block.kpi.revpar, currency),
      n1: { bp: block.n1.variationBp.revpar },
      prev: block.previous ? { bp: block.previous.variationBp.revpar } : null,
    },
  ];
  const n1HasData = block.n1.kpi.available > 0;
  return (
    <Card
      size="small"
      title={
        <Flex justify="space-between" align="center" gap={8} wrap>
          <span>{title}</span>
          {block.estimated ? <Tag color="gold">{t('estimated')}</Tag> : null}
        </Flex>
      }
      aria-label={title}
    >
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        {hint}
      </Typography.Text>
      <div style={{ marginTop: 8 }}>
        {rows.map((r) => (
          <div key={r.key} style={{ padding: '8px 0', borderTop: '1px solid var(--ant-color-border-secondary, #f0f0f0)' }}>
            <Statistic
              title={t(`kpi.${r.key}`)}
              value={r.value}
              valueStyle={{ fontSize: 22 }}
            />
            <div style={{ marginTop: 4 }}>
              {n1HasData ? (
                <Delta bp={r.n1.bp} points={r.n1.points} label={t('vsN1')} lang={lang} />
              ) : (
                <Tag>{t('noN1')}</Tag>
              )}
              {r.prev ? (
                <Delta bp={r.prev.bp} points={r.prev.points} label={t('vsPrevious')} lang={lang} />
              ) : null}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
type Var = { bp: number | null; points?: string };

function Movements({ d }: { d: NonNullable<Dashboard['today']> }) {
  const { t } = useTranslation('analytics');
  const m = d.movements;
  const pct = (done: number, exp: number) => (exp ? Math.round((done / exp) * 100) : 0);
  return (
    <Row gutter={[16, 12]}>
      <Col xs={12} md={6}>
        <Statistic title={t('movements.arrivals')} value={`${m.arrivals.done} / ${m.arrivals.expected}`} />
        <Progress percent={pct(m.arrivals.done, m.arrivals.expected)} size="small" showInfo={false} aria-label={t('movements.arrivals')} />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('movements.doneOfPlanned')}
        </Typography.Text>
      </Col>
      <Col xs={12} md={6}>
        <Statistic title={t('movements.departures')} value={`${m.departures.done} / ${m.departures.expected}`} />
        <Progress percent={pct(m.departures.done, m.departures.expected)} size="small" showInfo={false} aria-label={t('movements.departures')} />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('movements.doneOfPlanned')}
        </Typography.Text>
      </Col>
      <Col xs={12} md={6}>
        <Statistic title={t('movements.inHouse')} value={m.inHouse} />
      </Col>
      <Col xs={12} md={6}>
        <Statistic
          title={t('movements.occupancy')}
          value={`${d.occupancy.sold} / ${d.occupancy.available}`}
        />
        <Progress
          percent={Math.round(d.occupancy.bp / 100)}
          size="small"
          showInfo={false}
          aria-label={t('movements.occupancy')}
        />
      </Col>
    </Row>
  );
}

function RevenueByDept({
  title,
  revenue,
  currency,
  estimated,
}: {
  title: string;
  revenue: { total: number; byDepartment: Record<string, number> };
  currency: string;
  estimated: boolean;
}) {
  const { t } = useTranslation('analytics');
  const label = useDeptLabel();
  const rows = Object.entries(revenue.byDepartment)
    .filter(([, v]) => v !== 0)
    .sort((a, b) => b[1] - a[1])
    .map(([code, value]) => ({ code, name: label(code), value }));
  return (
    <Card
      size="small"
      title={
        <Flex justify="space-between" align="center" gap={8} wrap>
          <span>{title}</span>
          {estimated ? <Tag color="gold">{t('estimated')}</Tag> : null}
        </Flex>
      }
    >
      <Statistic title={t('revenue.total')} value={money(revenue.total, currency)} />
      {rows.length ? (
        <Table
          size="small"
          rowKey="code"
          pagination={false}
          style={{ marginTop: 8 }}
          dataSource={rows}
          columns={[
            { title: t('revenue.department'), dataIndex: 'name' },
            {
              title: t('revenue.amount'),
              dataIndex: 'value',
              align: 'right',
              render: (v: number) => money(v, currency),
            },
            {
              title: '%',
              align: 'right',
              width: 70,
              render: (_: unknown, r: { value: number }) =>
                revenue.total ? `${Math.round((r.value / revenue.total) * 100)} %` : '—',
            },
          ]}
        />
      ) : (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t('revenue.none')} />
      )}
    </Card>
  );
}

function Trends({ d }: { d: Dashboard }) {
  const { t, i18n } = useTranslation('analytics');
  const lang = i18n.language;
  const s = d.series!;
  const daily = s.daily.map((x) => ({
    date: x.date,
    occupancy: x.hasData ? Math.round(x.occupancyBp) / 100 : null,
    revpar: x.hasData ? x.revpar : null,
  }));
  const monthly = s.monthly.map((x) => ({
    month: x.month,
    revenue: x.totalRevenue,
    revenueN1: x.n1.hasData ? x.n1.totalRevenue : null,
    occupancy: Math.round(x.occupancyBp) / 100,
    occupancyN1: x.n1.hasData ? Math.round(x.n1.occupancyBp) / 100 : null,
  }));
  const day = (v: string) => (lang.startsWith('fr') ? `${v.slice(8)}/${v.slice(5, 7)}` : `${v.slice(5, 7)}/${v.slice(8)}`);
  const month = (v: string) => {
    const date = new Date(`${v}-01T00:00:00Z`);
    return new Intl.DateTimeFormat(lang, { month: 'short', timeZone: 'UTC' }).format(date);
  };
  return (
    <Row gutter={[16, 16]}>
      <Col xs={24} lg={12}>
        <Card size="small" title={t('charts.last30')}>
          <LineSeriesChart
            label={t('charts.last30')}
            data={daily}
            xKey="date"
            xFormat={day}
            series={[
              { key: 'occupancy', label: t('kpi.occupancy') },
              { key: 'revpar', label: t('kpi.revpar'), axis: 'right' },
            ]}
            yFormat={(v) => `${v} %`}
            yRightFormat={(v) => compact(v, lang)}
            tooltipFormat={(v, key) => (key === 'occupancy' ? `${v} %` : money(v, d.currency))}
          />
        </Card>
      </Col>
      <Col xs={24} lg={12}>
        <Card size="small" title={t('charts.months12')}>
          <BarSeriesChart
            label={t('charts.months12')}
            data={monthly}
            xKey="month"
            xFormat={month}
            series={[
              { key: 'revenue', label: t('charts.revenue') },
              { key: 'revenueN1', label: t('charts.revenueN1'), reference: true },
            ]}
            yFormat={(v) => compact(v, lang)}
            tooltipFormat={(v) => money(v, d.currency)}
          />
        </Card>
      </Col>
    </Row>
  );
}

/**
 * Real-time dashboard (OP-100), open to every plan: occupancy and movements of the day, revenue of
 * the day and of the month by department, TO / ADR / RevPAR for the day, month and year with N-1 and
 * previous-period comparison. Closed days come from the night audit; the open day is an estimate.
 */
export function DashboardView() {
  const { t, i18n } = useTranslation('analytics');
  const { has } = useCan();
  const properties = useMeStore((s) => s.me?.properties) ?? [];
  const active = usePropertyStore((s) => s.id);
  const [sel, setSel] = useState<string | null>(null);
  const initial = properties.some((p) => p.id === active) ? active! : ALL;
  const value = sel ?? (properties.length > 1 ? initial : (properties[0]?.id ?? ALL));
  const propertyId = value === ALL ? undefined : value;
  const q = useDashboard(propertyId);
  useDashboardLive();
  const d = q.data;
  const advanced = has('analytics.advanced');

  return (
    <section aria-label={t('title')}>
      {!advanced ? <UpsellBanner /> : null}
      <Flex justify="space-between" align="center" gap={12} wrap style={{ marginBottom: 16 }}>
        <Flex align="center" gap={8} wrap>
          {properties.length > 1 ? (
            <Select
              aria-label={t('property')}
              value={value}
              onChange={setSel}
              style={{ minWidth: 220 }}
              options={[
                { value: ALL, label: t('allProperties') },
                ...properties.map((p) => ({ value: p.id, label: p.name })),
              ]}
            />
          ) : null}
          {d && !d.empty && d.businessDate ? (
            <Typography.Text type="secondary">
              {t('businessDate', {
                date: new Intl.DateTimeFormat(i18n.language, { dateStyle: 'full', timeZone: 'UTC' }).format(
                  new Date(`${d.businessDate}T00:00:00Z`),
                ),
              })}
              {d.timezone ? ` · ${d.timezone}` : ''}
            </Typography.Text>
          ) : null}
        </Flex>
        {advanced ? (
          <Link to="/reports">{t('openReports')}</Link>
        ) : null}
      </Flex>
      <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} rows={8}>
        {!d || d.empty || !d.kpis || !d.today || !d.month || !d.series ? (
          <Empty description={t('empty')} />
        ) : (
          <Flex vertical gap={16}>
            <Card size="small" title={t('today')} extra={d.today.estimated ? <Tag color="gold">{t('estimated')}</Tag> : null}>
              <Movements d={d.today} />
            </Card>
            <Row gutter={[16, 16]}>
              <Col xs={24} md={8}>
                <PeriodCard
                  title={t('periods.day')}
                  block={d.kpis.day}
                  currency={d.currency}
                  hint={dayText(d.kpis.day.period.from, i18n.language)}
                />
              </Col>
              <Col xs={24} md={8}>
                <PeriodCard
                  title={t('periods.mtd')}
                  block={d.kpis.mtd}
                  currency={d.currency}
                  hint={rangeText(d.kpis.mtd.period.from, d.kpis.mtd.period.to, i18n.language)}
                />
              </Col>
              <Col xs={24} md={8}>
                <PeriodCard
                  title={t('periods.ytd')}
                  block={d.kpis.ytd}
                  currency={d.currency}
                  hint={rangeText(d.kpis.ytd.period.from, d.kpis.ytd.period.to, i18n.language)}
                />
              </Col>
            </Row>
            <Row gutter={[16, 16]}>
              <Col xs={24} lg={12}>
                <RevenueByDept
                  title={t('revenue.today')}
                  revenue={d.today.revenue}
                  currency={d.currency}
                  estimated={d.today.estimated}
                />
              </Col>
              <Col xs={24} lg={12}>
                <RevenueByDept
                  title={t('revenue.month')}
                  revenue={d.month.revenue}
                  currency={d.currency}
                  estimated={d.month.estimated}
                />
              </Col>
            </Row>
            <Trends d={d} />
            <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: 0 }}>
              {t('definitions')}
            </Typography.Paragraph>
          </Flex>
        )}
      </State>
    </section>
  );
}

export type { Kpi };
