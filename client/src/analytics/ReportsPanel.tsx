import { DownloadOutlined, LockOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { App as AntApp, Alert, Button, Card, Empty, Flex, List, Modal, Radio, Select, Space, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { REPORT_GROUPS } from '@hm/shared';

import { aKeys, aget, downloadExport, qs, useCatalogue } from './api';
import type { Cell, CatalogueEntry, ColumnType, ReportFormat, TabularReport } from './api';
import { State } from './common';
import { bpText, dayText, money } from './format';

export interface Filters {
  propertyId: string | null;
  from: string;
  to: string;
}

/** One cell as the screen shows it (integers in minor units for money, basis points for ratios). */
function cellText(v: Cell, type: ColumnType, cur: string, lang: string): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return type === 'date' ? dayText(v, lang, 'short') : v;
  switch (type) {
    case 'money':
      return money(v, cur);
    case 'bp':
      return bpText(v, lang, 2);
    case 'int':
      return new Intl.NumberFormat(lang).format(v);
    case 'pct':
    case 'decimal':
      return new Intl.NumberFormat(lang).format(v);
    default:
      return String(v);
  }
}

export function ReportTable({ report }: { report: TabularReport }) {
  const { i18n } = useTranslation('analytics');
  const lang = i18n.language;
  return (
    <Flex vertical gap={16}>
      {report.summary.length ? (
        <Flex gap={12} wrap>
          {report.summary.map((s) => (
            <Card key={s.label} size="small" style={{ minWidth: 150 }}>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {s.label}
              </Typography.Text>
              <div style={{ fontSize: 18, fontWeight: 600 }}>{cellText(s.value, s.type, report.currency, lang)}</div>
            </Card>
          ))}
        </Flex>
      ) : null}
      {report.sections.map((s, i) => {
        const right = (type: ColumnType) => (type === 'text' || type === 'date' ? 'left' : 'right');
        return (
          <div key={`${s.title ?? 's'}-${i}`}>
            {s.title ? <Typography.Title level={5}>{s.title}</Typography.Title> : null}
            <Table
              size="small"
              rowKey={(row) => row.map((c) => String(c ?? '')).join('|')}
              pagination={s.rows.length > 31 ? { pageSize: 31, showSizeChanger: false } : false}
              scroll={{ x: 'max-content' }}
              dataSource={s.rows}
              locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
              columns={s.columns.map((c, ci) => ({
                title: c.label,
                align: right(c.type) as 'left' | 'right',
                render: (_: unknown, row: Cell[]) => cellText(row[ci] ?? null, c.type, report.currency, lang),
              }))}
              summary={
                s.totals
                  ? () => (
                      <Table.Summary.Row>
                        {s.columns.map((c, ci) => (
                          <Table.Summary.Cell key={c.label + ci} index={ci} align={right(c.type) as 'left' | 'right'}>
                            <strong>{cellText(s.totals![ci] ?? null, c.type, report.currency, lang)}</strong>
                          </Table.Summary.Cell>
                        ))}
                      </Table.Summary.Row>
                    )
                  : undefined
              }
            />
          </div>
        );
      })}
      {report.notes.map((n) => (
        <Typography.Text key={n} type="secondary" style={{ fontSize: 12 }}>
          {n}
        </Typography.Text>
      ))}
    </Flex>
  );
}

/** Export dialog: format (CSV, Excel, branded PDF) and language of the file. */
export function ExportModal({
  open,
  onClose,
  reportKey,
  title,
  filters,
  period,
}: {
  open: boolean;
  onClose: () => void;
  reportKey: string;
  title: string;
  filters: Filters;
  period: boolean;
}) {
  const { t, i18n } = useTranslation('analytics');
  const { message } = AntApp.useApp();
  const [format, setFormat] = useState<ReportFormat>('pdf');
  const [locale, setLocale] = useState<'fr' | 'en'>(i18n.language.startsWith('en') ? 'en' : 'fr');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try {
      const query = qs({
        format,
        locale,
        propertyId: filters.propertyId,
        ...(period ? { from: filters.from, to: filters.to } : {}),
      });
      await downloadExport(`/reports/${reportKey}/export${query}`, `${reportKey}-${filters.from}_${filters.to}.${format}`);
      void message.success(t('export.done'));
      onClose();
    } catch {
      void message.error(t('export.failed'));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('export.title', { report: title })}
      okText={t('export.download')}
      cancelText={t('cancel')}
      okButtonProps={{ icon: <DownloadOutlined />, loading: busy }}
      onOk={() => void run()}
      destroyOnHidden
    >
      <Space direction="vertical" size={16} style={{ width: '100%' }}>
        <div>
          <Typography.Text strong>{t('export.format')}</Typography.Text>
          <div style={{ marginTop: 8 }}>
            <Radio.Group
              value={format}
              onChange={(e) => setFormat(e.target.value as ReportFormat)}
              optionType="button"
              buttonStyle="solid"
              aria-label={t('export.format')}
              options={[
                { value: 'pdf', label: t('export.pdf') },
                { value: 'xlsx', label: t('export.xlsx') },
                { value: 'csv', label: t('export.csv') },
              ]}
            />
          </div>
          <Typography.Paragraph type="secondary" style={{ margin: '8px 0 0', fontSize: 12 }}>
            {t(`export.hint.${format}`)}
          </Typography.Paragraph>
        </div>
        <div>
          <Typography.Text strong>{t('export.language')}</Typography.Text>
          <div style={{ marginTop: 8 }}>
            <Radio.Group
              value={locale}
              onChange={(e) => setLocale(e.target.value as 'fr' | 'en')}
              optionType="button"
              aria-label={t('export.language')}
              options={[
                { value: 'fr', label: 'Français' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>
        </div>
        <Typography.Text type="secondary">
          {period ? t('export.period', { from: dayText(filters.from, i18n.language), to: dayText(filters.to, i18n.language) }) : t('export.snapshot')}
        </Typography.Text>
      </Space>
    </Modal>
  );
}

const GROUP_ORDER: readonly string[] = REPORT_GROUPS;

/**
 * Reports page body: catalogue filtered by department, preview on screen and export. A report the
 * caller cannot open (permission or plan) is listed locked, never hidden silently.
 */
export function ReportsPanel({ filters }: { filters: Filters }) {
  const { t, i18n } = useTranslation('analytics');
  const lang = i18n.language;
  const cat = useCatalogue();
  const [group, setGroup] = useState<string>('all');
  const [picked, setPicked] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const entries = (cat.data ?? []).filter((e) => group === 'all' || e.group === group);
  const current: CatalogueEntry | undefined =
    (cat.data ?? []).find((e) => e.key === picked && e.allowed) ??
    entries.find((e) => e.allowed) ??
    undefined;
  const q = useQuery({
    queryKey: [...aKeys.report, current?.key, filters, lang],
    queryFn: () =>
      aget<TabularReport>(
        `/reports/${current!.key}${qs({
          propertyId: filters.propertyId,
          locale: lang.startsWith('en') ? 'en' : 'fr',
          ...(current!.period ? { from: filters.from, to: filters.to } : {}),
        })}`,
      ),
    enabled: !!current && !!filters.propertyId,
  });
  const groups = GROUP_ORDER.filter((g) => (cat.data ?? []).some((e) => e.group === g));
  return (
    <State loading={cat.isLoading} error={cat.error} onRetry={() => void cat.refetch()} rows={6}>
      <Flex gap={16} wrap align="flex-start">
        <Card size="small" style={{ flex: '1 1 260px', maxWidth: 360, minWidth: 240 }} title={t('reports.catalogue')}>
          <Select
            aria-label={t('reports.department')}
            value={group}
            onChange={setGroup}
            style={{ width: '100%', marginBottom: 8 }}
            options={[
              { value: 'all', label: t('reports.allDepartments') },
              ...groups.map((g) => ({ value: g, label: t(`group.${g}`) })),
            ]}
          />
          <List
            size="small"
            dataSource={entries}
            locale={{ emptyText: t('reports.noneInGroup') }}
            renderItem={(e) => (
              <List.Item
                key={e.key}
                style={{ cursor: e.allowed ? 'pointer' : 'not-allowed', opacity: e.allowed ? 1 : 0.6 }}
                onClick={() => e.allowed && setPicked(e.key)}
                role="button"
                aria-disabled={!e.allowed}
                aria-pressed={current?.key === e.key}
                tabIndex={e.allowed ? 0 : -1}
                onKeyDown={(ev) => {
                  if (e.allowed && (ev.key === 'Enter' || ev.key === ' ')) setPicked(e.key);
                }}
                extra={
                  e.allowed ? null : (
                    <Tag icon={<LockOutlined />}>{t(e.reason === 'plan' ? 'reports.lockedPlan' : 'reports.lockedPermission')}</Tag>
                  )
                }
              >
                <Typography.Text strong={current?.key === e.key}>{t(`report.${e.key}`)}</Typography.Text>
              </List.Item>
            )}
          />
        </Card>
        <div style={{ flex: '3 1 420px', minWidth: 0 }}>
          {!current ? (
            <Empty description={t('reports.pick')} />
          ) : (
            <Card
              size="small"
              title={t(`report.${current.key}`)}
              extra={
                <Button type="primary" icon={<DownloadOutlined />} onClick={() => setExporting(true)} disabled={!q.data}>
                  {t('export.button')}
                </Button>
              }
            >
              <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()} rows={6}>
                {q.data ? <ReportTable report={q.data} /> : <Alert type="info" message={t('reports.pick')} />}
              </State>
            </Card>
          )}
        </div>
      </Flex>
      {current ? (
        <ExportModal
          open={exporting}
          onClose={() => setExporting(false)}
          reportKey={current.key}
          title={t(`report.${current.key}`)}
          filters={filters}
          period={current.period}
        />
      ) : null}
    </State>
  );
}
