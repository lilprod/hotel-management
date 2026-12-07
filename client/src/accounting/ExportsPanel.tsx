import { CheckCircleOutlined, DownloadOutlined, EyeOutlined, ExportOutlined, LockOutlined, WarningOutlined } from '@ant-design/icons';
import { Alert, App, Button, Checkbox, Descriptions, Flex, Form, Modal, Radio, Result, Space, Table, Tag, Tooltip, Typography } from 'antd';
import { Link } from 'react-router-dom';

import { SUBSCRIPTION_PATH } from '../billing/common';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../auth/useApiError';
import { State } from '../analytics/common';
import { money } from '../analytics/format';
import {
  cKeys,
  cget,
  cpost,
  monthText,
  PROFILES,
  qs,
  type EntriesResponse,
  type ExportPreview,
  type ExportRow,
  type Profile,
} from './api';

const short = (h: string | null) => (h ? `${h.slice(0, 10)}…` : '—');

function dateTime(iso: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Lome' }).format(new Date(iso));
}

/** Export modal: month, profile (Generic / Sage 100 / Odoo — hypotheses), format, journals. */
export function ExportModal({
  open,
  onClose,
  propertyId,
  month,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  propertyId: string;
  month: string;
  onDone: (r: ExportRow) => void;
}) {
  const { t, i18n } = useTranslation('accounting');
  const toMessage = useApiError();
  const [profile, setProfile] = useState<Profile>('GENERIC');
  const [format, setFormat] = useState<'CSV' | 'XLSX'>('CSV');
  const [journals, setJournals] = useState<string[]>([]);
  const entries = useQuery({
    queryKey: [...cKeys.entries, propertyId, month],
    queryFn: () => cget<EntriesResponse>(`/entries${qs({ propertyId, month, limit: 1000 })}`),
    enabled: open,
  });
  const run = useMutation({
    mutationFn: () => cpost<ExportRow>('/exports', { propertyId, month, profile, format, journals }),
    onSuccess: (r) => {
      onDone(r);
      onClose();
    },
  });
  const d = entries.data;
  const blocked = !!d && (d.missing.length > 0 || !d.balanced);
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('exports.modalTitle', { month: monthText(month, i18n.language) })}
      okText={t('exports.run')}
      cancelText={t('cancel')}
      okButtonProps={{ icon: <DownloadOutlined />, disabled: blocked || !d }}
      confirmLoading={run.isPending}
      onOk={() => run.mutate()}
      width={620}
    >
      {d?.status === 'CLOSED' ? (
        <Alert type="success" icon={<LockOutlined />} showIcon style={{ marginBottom: 12 }} message={t('exports.frozen')} />
      ) : d ? (
        <Alert type="info" showIcon style={{ marginBottom: 12 }} message={t('exports.live')} />
      ) : null}
      {d?.missing.length ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('exports.missing', { count: d.missing.length })}
          description={
            <ul style={{ margin: 0, paddingInlineStart: 18 }}>
              {d.missing.map((m) => (
                <li key={`${m.kind}:${m.key}`}>
                  {t(`kinds.${m.kind}`)} : {m.label}
                </li>
              ))}
            </ul>
          }
        />
      ) : null}
      {run.error ? <Alert type="error" showIcon style={{ marginBottom: 12 }} message={toMessage(run.error)} /> : null}
      <Form layout="vertical">
        <Form.Item label={t('exports.profile')}>
          <Radio.Group value={profile} onChange={(e) => setProfile(e.target.value as Profile)}>
            <Space direction="vertical">
              {PROFILES.map((p) => (
                <Radio key={p} value={p}>
                  <strong>{t(`profiles.${p}.name`)}</strong>{' '}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {t(`profiles.${p}.help`)}
                  </Typography.Text>
                </Radio>
              ))}
            </Space>
          </Radio.Group>
        </Form.Item>
        <Form.Item label={t('exports.format')}>
          <Radio.Group value={format} onChange={(e) => setFormat(e.target.value as 'CSV' | 'XLSX')} optionType="button">
            <Radio value="CSV">CSV</Radio>
            <Radio value="XLSX">Excel (.xlsx)</Radio>
          </Radio.Group>
        </Form.Item>
        <Form.Item label={t('exports.journals')} extra={t('exports.journalsHelp')}>
          <Checkbox.Group
            value={journals}
            onChange={(v) => setJournals(v as string[])}
            options={(d?.journals ?? []).map((j) => ({ value: j.code, label: `${j.code} (${j.entries})` }))}
          />
        </Form.Item>
      </Form>
      {d ? (
        <Descriptions size="small" column={2} bordered>
          <Descriptions.Item label={t('entries.count')}>{d.entryCount}</Descriptions.Item>
          <Descriptions.Item label={t('entries.balance')}>
            {d.balanced ? <Tag color="green">{t('entries.balanced')}</Tag> : <Tag color="red">{t('entries.unbalanced')}</Tag>}
          </Descriptions.Item>
          <Descriptions.Item label={t('entries.debit')}>{money(d.totals.debit, d.currency)}</Descriptions.Item>
          <Descriptions.Item label={t('entries.credit')}>{money(d.totals.credit, d.currency)}</Descriptions.Item>
        </Descriptions>
      ) : null}
    </Modal>
  );
}

/** Table preview of an export file (first rows) with its hash check. */
export function PreviewModal({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation('accounting');
  const q = useQuery({
    queryKey: [...cKeys.exports, 'preview', id],
    queryFn: () => cget<ExportPreview>(`/exports/${id}/preview${qs({ limit: 200 })}`),
    enabled: !!id,
  });
  const p = q.data;
  return (
    <Modal open={!!id} onCancel={onClose} footer={null} width={1360} title={p?.export.fileName ?? t('exports.preview')}>
      <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
        {p ? (
          <>
            <Flex gap={8} wrap style={{ marginBottom: 12 }}>
              <Tag>{t(`profiles.${p.export.profile}.name`)}</Tag>
              <Tag>{p.export.format}</Tag>
              <Tag>{t('exports.separator', { sep: p.separator })}</Tag>
              <Tag>{p.encoding}</Tag>
              <Tag>{t(p.header ? 'exports.withHeader' : 'exports.noHeader')}</Tag>
              {p.matches ? (
                <Tag color="green" icon={<CheckCircleOutlined />}>
                  {t('exports.hashOk')}
                </Tag>
              ) : (
                <Tag color="red" icon={<WarningOutlined />}>
                  {t('exports.hashKo')}
                </Tag>
              )}
              <Typography.Text type="secondary" copyable={{ text: p.hash }} style={{ fontSize: 12 }}>
                SHA-256 {short(p.hash)}
              </Typography.Text>
            </Flex>
            <Table<{ n: number; cells: string[] }>
              size="small"
              rowKey="n"
              dataSource={p.rows.map((cells, n) => ({ n, cells }))}
              pagination={{ pageSize: 15, showSizeChanger: false }}
              scroll={{ x: 'max-content' }}
              columns={p.columns.map((c, i) => ({
                title: c,
                key: String(i),
                ellipsis: i === 5,
                width: i === 5 ? 280 : undefined,
                onCell: () => ({ style: { whiteSpace: i === 5 ? undefined : 'nowrap' } }),
                onHeaderCell: () => ({ style: { whiteSpace: 'nowrap' } }),
                align: i === 6 || i === 7 ? ('right' as const) : undefined,
                render: (_: unknown, r: { cells: string[] }) => r.cells[i],
              }))}
            />
            <Typography.Text type="secondary">{t('exports.rowCount', { count: p.rowCount })}</Typography.Text>
          </>
        ) : null}
      </State>
    </Modal>
  );
}

/** Exports of the property: history (period, profile, totals, hash, author) and new export. */
export function ExportsPanel({
  propertyId,
  month,
  enabled,
  canExport,
}: {
  propertyId: string;
  month: string;
  enabled: boolean;
  canExport: boolean;
}) {
  const { t, i18n } = useTranslation('accounting');
  const { message } = App.useApp();
  const toMessage = useApiError();
  const client = useQueryClient();
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<string | null>(null);
  const q = useQuery({
    queryKey: [...cKeys.exports, propertyId],
    queryFn: () => cget<{ items: ExportRow[] }>(`/exports${qs({ propertyId })}`),
    enabled,
  });
  const download = useMutation({
    mutationFn: (id: string) => cget<{ url: string; name: string }>(`/exports/${id}/download`),
    onSuccess: (r) => {
      window.open(r.url, '_blank', 'noopener');
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  if (!enabled)
    return (
      <Result
        icon={<LockOutlined />}
        title={t('upsell.lockedTitle')}
        subTitle={t('upsell.lockedBody')}
        extra={
          <Link to={SUBSCRIPTION_PATH}>
            <Button type="primary">{t('upsell.cta')}</Button>
          </Link>
        }
      />
    );
  return (
    <>
      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">{t('exports.help')}</Typography.Text>
        {canExport ? (
          <Button type="primary" icon={<ExportOutlined />} onClick={() => setOpen(true)}>
            {t('exports.new', { month: monthText(month, i18n.language) })}
          </Button>
        ) : null}
      </Flex>
      <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
        <Table<ExportRow>
          size="small"
          rowKey="id"
          dataSource={q.data?.items ?? []}
          pagination={{ pageSize: 20, showSizeChanger: false }}
          scroll={{ x: 1110 }}
          locale={{ emptyText: t('exports.empty') }}
          columns={[
            { title: t('cols.period'), dataIndex: 'month', width: 125, render: (v: string) => monthText(v, i18n.language) },
            {
              title: t('exports.profile'),
              width: 150,
              render: (_, r) => (
                <>
                  {t(`profiles.${r.profile}.name`)} <Tag>{r.format}</Tag>
                </>
              ),
            },
            {
              title: t('exports.journals'),
              dataIndex: 'journals',
              width: 80,
              render: (v: string[]) => (v.length ? v.join(', ') : t('exports.allJournals')),
            },
            { title: t('exports.lines'), dataIndex: 'lineCount', width: 70, align: 'right' },
            { title: t('cols.debit'), dataIndex: 'totalDebit', align: 'right', width: 120, render: (v: number, r) => money(v, r.currency) },
            { title: t('cols.credit'), dataIndex: 'totalCredit', align: 'right', width: 120, render: (v: number, r) => money(v, r.currency) },
            {
              title: 'SHA-256',
              dataIndex: 'fileHash',
              width: 115,
              render: (v: string | null) => (
                <Tooltip title={v}>
                  <Typography.Text code style={{ fontSize: 11 }}>
                    {short(v)}
                  </Typography.Text>
                </Tooltip>
              ),
            },
            {
              title: t('exports.state'),
              width: 95,
              render: (_, r) =>
                r.frozen ? (
                  <Tag color="green" icon={<LockOutlined />}>
                    {t('exports.frozenTag')}
                  </Tag>
                ) : (
                  <Tag>{t('exports.liveTag')}</Tag>
                ),
            },
            {
              title: t('exports.by'),
              width: 180,
              render: (_, r) => (
                <>
                  {r.author ?? '—'}
                  <br />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {dateTime(r.createdAt, i18n.language)}
                  </Typography.Text>
                </>
              ),
            },
            {
              title: '',
              width: 80,
              render: (_, r) => (
                <Space>
                  <Tooltip title={t('exports.preview')}>
                    <Button size="small" icon={<EyeOutlined />} aria-label={t('exports.preview')} onClick={() => setPreview(r.id)} />
                  </Tooltip>
                  {canExport ? (
                    <Tooltip title={t('exports.download')}>
                      <Button
                        size="small"
                        icon={<DownloadOutlined />}
                        aria-label={t('exports.download')}
                        loading={download.isPending && download.variables === r.id}
                        onClick={() => download.mutate(r.id)}
                      />
                    </Tooltip>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
      </State>
      <ExportModal
        open={open}
        onClose={() => setOpen(false)}
        propertyId={propertyId}
        month={month}
        onDone={(r) => {
          void message.success(t('exports.done', { name: r.fileName }));
          void client.invalidateQueries({ queryKey: cKeys.exports });
          if (r.url) window.open(r.url, '_blank', 'noopener');
        }}
      />
      <PreviewModal id={preview} onClose={() => setPreview(null)} />
    </>
  );
}
