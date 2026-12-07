import { DownloadOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Alert, App as AntApp, Button, Descriptions, Drawer, Select, Skeleton, Space, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@hm/ui';

import { useCan } from '../auth/useCan';

import { importsApi, type EntityKey, type RunLine } from './api';
import { importKeys, useImportError } from './hooks';

const ENTITIES: EntityKey[] = ['guests', 'companies', 'room_types', 'rooms', 'rates', 'reservations', 'items'];

/** Immutable history of the imports: who, when, type, file, result, and the report of each run. */
export function HistoryTab() {
  const { t, i18n } = useTranslation('imports');
  const [entity, setEntity] = useState<EntityKey | undefined>();
  const [open, setOpen] = useState<RunLine | null>(null);
  const runs = useQuery({
    queryKey: importKeys.runs(entity ?? 'all'),
    queryFn: () => importsApi.runs(50, entity),
  });
  const items = runs.data?.items ?? [];
  const when = (iso: string) => new Date(iso).toLocaleString(i18n.language);

  return (
    <div>
      <Typography.Paragraph type="secondary">{t('history.hint')}</Typography.Paragraph>
      <Space style={{ marginBottom: 12 }}>
        <Select
          allowClear
          style={{ minWidth: 220 }}
          aria-label={t('history.entity')}
          placeholder={t('history.all')}
          value={entity}
          onChange={(v: EntityKey | undefined) => setEntity(v)}
          options={ENTITIES.map((e) => ({ value: e, label: t(`entities.${e}.name`) }))}
        />
      </Space>
      {runs.isError && <Alert type="error" showIcon message={t('loadError')} />}
      {!runs.isLoading && !runs.isError && items.length === 0 ? (
        <EmptyState title={t('history.empty')} description={t('history.emptyHint')} />
      ) : (
        <Table<RunLine>
          size="small"
          rowKey="id"
          loading={runs.isLoading}
          dataSource={items}
          pagination={{ pageSize: 10, hideOnSinglePage: true }}
          scroll={{ x: 760 }}
          columns={[
            { title: t('history.when'), width: 160, render: (_: unknown, r) => when(r.finishedAt) },
            { title: t('history.entity'), render: (_: unknown, r) => t(`entities.${r.entity}.name`) },
            {
              title: t('history.file'),
              render: (_: unknown, r) => (
                <Typography.Text ellipsis style={{ maxWidth: 200 }}>
                  {r.fileName ?? '—'}
                </Typography.Text>
              ),
            },
            { title: t('history.by'), dataIndex: 'by', render: (v: string | null) => v ?? '—' },
            {
              title: t('history.mode'),
              render: (_: unknown, r) => (
                <Tag color={r.mode === 'LIVE' ? 'blue' : 'default'}>
                  {r.mode === 'LIVE' ? t('history.live') : t('history.dry')}
                </Tag>
              ),
            },
            {
              title: t('history.status'),
              render: (_: unknown, r) => (
                <Tag color={r.status === 'COMPLETED' ? 'green' : 'red'}>
                  {r.status === 'COMPLETED' ? t('history.completed') : t('history.failed')}
                </Tag>
              ),
            },
            {
              title: t('history.result'),
              render: (_: unknown, r) =>
                r.mode === 'LIVE'
                  ? t('history.totals', {
                      created: r.totals.created ?? 0,
                      updated: r.totals.updated ?? 0,
                      skipped: r.totals.skipped ?? 0,
                      bad: (r.totals.invalid ?? 0) + (r.totals.failed ?? 0),
                    })
                  : t('preview.simulated', {
                      create: r.totals.wouldCreate ?? 0,
                      update: r.totals.wouldUpdate ?? 0,
                      skip: r.totals.wouldSkip ?? 0,
                      invalid: r.totals.invalid ?? 0,
                    }),
            },
            {
              title: '',
              width: 100,
              render: (_: unknown, r) => <Button size="small" onClick={() => setOpen(r)}>{t('history.open')}</Button>,
            },
          ]}
        />
      )}
      <RunDrawer run={open} onClose={() => setOpen(null)} />
    </div>
  );
}

function RunDrawer({ run, onClose }: { run: RunLine | null; onClose: () => void }) {
  const { t, i18n } = useTranslation('imports');
  const { message } = AntApp.useApp();
  const toMessage = useImportError();
  const { can } = useCan();
  const report = useQuery({
    queryKey: ['imports', 'run', run?.id, i18n.language],
    queryFn: () => importsApi.runReport(run!.id, i18n.language),
    enabled: !!run,
  });
  const r = report.data?.run;
  const bad = (run?.totals.invalid ?? 0) + (run?.totals.failed ?? 0);
  return (
    <Drawer
      open={!!run}
      onClose={onClose}
      width={Math.min(720, window.innerWidth)}
      title={run ? `${t(`entities.${run.entity}.name`)} — ${run.fileName ?? ''}` : ''}
      destroyOnHidden
    >
      {report.isLoading && <Skeleton active />}
      {report.isError && <Alert type="error" showIcon message={t('loadError')} />}
      {run && r && (
        <>
          <Descriptions size="small" column={1} style={{ marginBottom: 16 }}>
            <Descriptions.Item label={t('report.when')}>{new Date(run.finishedAt).toLocaleString(i18n.language)}</Descriptions.Item>
            <Descriptions.Item label={t('report.by')}>{run.by ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('history.mode')}>
              {run.mode === 'LIVE' ? t('history.live') : t('history.dry')}
            </Descriptions.Item>
          </Descriptions>
          {r.report.error && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={r.report.error} />}
          {r.report.errors.length === 0 ? (
            <Alert type="success" showIcon message={t('report.none')} />
          ) : (
            <Table
              size="small"
              rowKey="row"
              pagination={{ pageSize: 10, hideOnSinglePage: true }}
              dataSource={r.report.errors}
              scroll={{ x: 480 }}
              columns={[
                { title: t('report.line'), dataIndex: 'row', width: 80 },
                {
                  title: t('report.reason'),
                  render: (_: unknown, e: { issues: { fieldLabel: string; message: string }[] }) => (
                    <Space direction="vertical" size={2}>
                      {e.issues.map((i, k) => (
                        <Typography.Text key={k} type="danger">
                          {i.fieldLabel ? `${i.fieldLabel} : ` : ''}
                          {i.message}
                        </Typography.Text>
                      ))}
                    </Space>
                  ),
                },
              ]}
            />
          )}
          {r.report.truncated && (
            <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
              {t('report.truncated')}
            </Typography.Paragraph>
          )}
          {bad > 0 && can('imports.read') && (
            <Button
              style={{ marginTop: 16 }}
              icon={<DownloadOutlined />}
              onClick={() =>
                void importsApi.errorsCsv(run.jobId, i18n.language).catch((e: unknown) => void message.error(toMessage(e)))
              }
            >
              {t('report.downloadErrors')}
            </Button>
          )}
        </>
      )}
    </Drawer>
  );
}
