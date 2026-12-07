import { CheckCircleOutlined, CloseCircleOutlined, LockOutlined } from '@ant-design/icons';
import { Alert, Card, Col, Row, Segmented, Statistic, Table, Tag, Typography, theme } from 'antd';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { State } from '../analytics/common';
import { dayText, money } from '../analytics/format';
import { cKeys, cget, qs, type BalanceRow, type EntriesResponse, type Entry, type EntryLine } from './api';

interface LineRow extends EntryLine {
  key: string;
  entry: Entry;
  first: boolean;
}

/** Journal entries of a month (preview or frozen), totals per journal and trial balance. */
export function EntriesPanel({ propertyId, month }: { propertyId: string; month: string }) {
  const { t, i18n } = useTranslation('accounting');
  const { token } = theme.useToken();
  const [journal, setJournal] = useState<string>('ALL');
  const q = useQuery({
    queryKey: [...cKeys.entries, propertyId, month],
    queryFn: () => cget<EntriesResponse>(`/entries${qs({ propertyId, month, limit: 1000 })}`),
  });
  const d = q.data;
  const cur = d?.currency ?? 'XOF';
  const entries = (d?.entries ?? []).filter((e) => journal === 'ALL' || e.journal === journal);
  const rows: LineRow[] = entries.flatMap((e) =>
    e.lines.map((l, i) => ({ ...l, key: `${e.piece}-${i}`, entry: e, first: i === 0 })),
  );
  const amount = (v: number) => (v ? money(v, cur) : '');
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {d ? (
        <>
          {d.missing.length ? (
            <Alert
              type="warning"
              showIcon
              style={{ marginBottom: 16 }}
              message={t('entries.missingTitle', { count: d.missing.length })}
              description={d.missing.map((m) => `${t(`kinds.${m.kind}`)} : ${m.label}`).join(' · ')}
            />
          ) : null}
          {d.status === 'CLOSED' ? (
            <Alert
              type={d.intact === false ? 'error' : 'success'}
              icon={<LockOutlined />}
              showIcon
              style={{ marginBottom: 16 }}
              message={t(d.intact === false ? 'entries.frozenMismatch' : 'entries.frozen')}
            />
          ) : null}
          <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic title={t('entries.count')} value={d.entryCount} />
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic title={t('entries.debit')} value={money(d.totals.debit, cur)} />
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic title={t('entries.credit')} value={money(d.totals.credit, cur)} />
              </Card>
            </Col>
            <Col xs={12} md={6}>
              <Card size="small">
                <Statistic
                  title={t('entries.balance')}
                  value={t(d.balanced ? 'entries.balanced' : 'entries.unbalanced')}
                  prefix={d.balanced ? <CheckCircleOutlined /> : <CloseCircleOutlined />}
                  valueStyle={{ color: d.balanced ? token.colorSuccess : token.colorError }}
                />
              </Card>
            </Col>
          </Row>
          <Typography.Paragraph type="secondary">
            {t(`entries.recognition.${d.recognition}`)} · {t('entries.analytic', { code: d.propertyCode })}
          </Typography.Paragraph>
          <Segmented
            style={{ marginBottom: 12 }}
            value={journal}
            onChange={(v) => setJournal(String(v))}
            options={[
              { value: 'ALL', label: t('entries.allJournals', { count: d.entryCount }) },
              ...d.journals.map((j) => ({ value: j.code, label: `${j.code} (${j.entries})` })),
            ]}
          />
          <Table<LineRow>
            size="small"
            rowKey="key"
            dataSource={rows}
            pagination={{ pageSize: 50, showSizeChanger: false }}
            scroll={{ x: 1100 }}
            rowClassName={(r) => (r.first ? 'hm-entry-first' : '')}
            columns={[
              { title: t('cols.journal'), width: 70, render: (_, r) => (r.first ? <Tag>{r.entry.journal}</Tag> : null) },
              { title: t('cols.date'), width: 110, render: (_, r) => (r.first ? dayText(r.entry.date, i18n.language, 'short') : null) },
              { title: t('cols.piece'), width: 130, render: (_, r) => (r.first ? <Typography.Text code>{r.entry.piece}</Typography.Text> : null) },
              { title: t('cols.account'), dataIndex: 'account', width: 90 },
              { title: t('cols.aux'), dataIndex: 'aux', width: 90 },
              { title: t('cols.label'), dataIndex: 'label', ellipsis: true },
              { title: t('cols.debit'), dataIndex: 'debit', align: 'right', width: 130, render: amount },
              { title: t('cols.credit'), dataIndex: 'credit', align: 'right', width: 130, render: amount },
              { title: t('cols.reference'), width: 140, render: (_, r) => (r.first ? r.entry.reference : null) },
              { title: t('cols.analytic'), dataIndex: 'analytic', width: 110 },
            ]}
          />
          <Typography.Title level={5} style={{ marginTop: 24 }}>
            {t('entries.trialBalance')}
          </Typography.Title>
          <Table<BalanceRow>
            size="small"
            rowKey={(r) => `${r.account}|${r.aux}`}
            dataSource={d.balance}
            pagination={false}
            scroll={{ x: 800 }}
            columns={[
              { title: t('cols.account'), dataIndex: 'account', width: 90 },
              {
                title: t('cols.name'),
                dataIndex: 'name',
                render: (v: string | null, r) => (
                  <>
                    {v ?? '—'} {r.toConfirm ? <Tag color="gold">{t('chart.toConfirm')}</Tag> : null}
                  </>
                ),
              },
              { title: t('cols.aux'), dataIndex: 'aux', width: 100 },
              { title: t('cols.debit'), dataIndex: 'debit', align: 'right', render: (v: number) => money(v, cur) },
              { title: t('cols.credit'), dataIndex: 'credit', align: 'right', render: (v: number) => money(v, cur) },
              { title: t('cols.solde'), dataIndex: 'balance', align: 'right', render: (v: number) => money(v, cur) },
            ]}
            summary={() => (
              <Table.Summary.Row>
                <Table.Summary.Cell index={0} colSpan={3}>
                  <strong>{t('entries.total')}</strong>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={3} align="right">
                  <strong>{money(d.totals.debit, cur)}</strong>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={4} align="right">
                  <strong>{money(d.totals.credit, cur)}</strong>
                </Table.Summary.Cell>
                <Table.Summary.Cell index={5} align="right">
                  <strong>{money(d.totals.debit - d.totals.credit, cur)}</strong>
                </Table.Summary.Cell>
              </Table.Summary.Row>
            )}
          />
        </>
      ) : null}
    </State>
  );
}
