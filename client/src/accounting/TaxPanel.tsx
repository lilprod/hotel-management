import { Card, Col, Row, Table, Typography } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';

import { State } from '../analytics/common';
import { money } from '../analytics/format';
import { cKeys, cget, qs, type TaxStatement } from './api';

/** EX-52: VAT and tourist tax of the month — night-audit report and tax accounts of the entries. */
export function TaxPanel({ propertyId, month }: { propertyId: string; month: string }) {
  const { t } = useTranslation('accounting');
  const q = useQuery({
    queryKey: [...cKeys.taxes, propertyId, month],
    queryFn: () => cget<TaxStatement>(`/tax-statement${qs({ propertyId, month })}`),
  });
  const section = q.data?.report.sections[0];
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      <Typography.Paragraph type="secondary">{t('taxes.help')}</Typography.Paragraph>
      <Row gutter={[16, 16]}>
        <Col xs={24} lg={14}>
          <Card size="small" title={t('taxes.report')}>
            <Table
              size="small"
              pagination={false}
              rowKey="n"
              dataSource={(section?.rows ?? []).map((cells, n) => ({ n, cells }))}
              columns={(section?.columns ?? []).map((c, i) => ({
                title: c.label,
                key: String(i),
                align: c.type === 'money' ? ('right' as const) : undefined,
                render: (_: unknown, r: { cells: (string | number)[] }) =>
                  c.type === 'money' ? money(Number(r.cells[i])) : r.cells[i],
              }))}
            />
          </Card>
        </Col>
        <Col xs={24} lg={10}>
          <Card size="small" title={t('taxes.ledger')}>
            <Table
              size="small"
              pagination={false}
              rowKey="account"
              dataSource={q.data?.ledger ?? []}
              columns={[
                { title: t('cols.account'), dataIndex: 'account' },
                { title: t('taxes.collected'), dataIndex: 'amount', align: 'right', render: (v: number) => money(v) },
              ]}
            />
          </Card>
        </Col>
      </Row>
    </State>
  );
}
