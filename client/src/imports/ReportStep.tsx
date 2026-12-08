import { DownloadOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Col,
  Descriptions,
  Result,
  Row,
  Space,
  Statistic,
  Table,
  Typography,
} from 'antd';
import { useTranslation } from 'react-i18next';

import { importsApi, type RowView } from './api';
import { useImportError, useJob } from './hooks';

interface Props {
  jobId: string;
  onNew: () => void;
  onHistory?: (() => void) | undefined;
}

/** Step 6: counters, located errors and the CSV of the error rows (correct, then re-import). */
export function ReportStep({ jobId, onNew, onHistory }: Props) {
  const { t, i18n } = useTranslation('imports');
  const { message } = AntApp.useApp();
  const toMessage = useImportError();
  const { job } = useJob(jobId);
  const bad = useQuery({
    queryKey: ['imports', 'report-rows', jobId, i18n.language],
    queryFn: async () => {
      const [a, b] = await Promise.all([
        importsApi.rows(jobId, 'INVALID', 0, i18n.language, 200),
        importsApi.rows(jobId, 'FAILED', 0, i18n.language, 200),
      ]);
      return [...a.items, ...b.items].sort((x, y) => x.rowNumber - y.rowNumber);
    },
  });
  const totals = job?.totals;
  const errors = (totals?.invalid ?? 0) + (totals?.failed ?? 0);
  const stopped = job?.status === 'CANCELLED';

  return (
    <div>
      <Result
        status={stopped || errors ? 'warning' : 'success'}
        title={
          stopped ? t('report.cancelled') : errors ? t('report.doneWithErrors') : t('report.done')
        }
        {...(stopped ? { subTitle: t('report.cancelledText') } : {})}
        style={{ paddingBottom: 0 }}
      />
      <Descriptions size="small" column={{ xs: 1, md: 3 }} style={{ marginBottom: 16 }}>
        <Descriptions.Item label={t('report.file')}>{job?.fileName ?? '—'}</Descriptions.Item>
        <Descriptions.Item label={t('report.when')}>
          {job?.completedAt ? new Date(job.completedAt).toLocaleString(i18n.language) : '—'}
        </Descriptions.Item>
        <Descriptions.Item label={t('history.entity')}>
          {job ? t(`entities.${job.entity}.name`) : '—'}
        </Descriptions.Item>
      </Descriptions>
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}>
          <Statistic
            title={t('report.created')}
            value={totals?.created ?? 0}
            valueStyle={{ color: 'var(--ant-color-success)' }}
          />
        </Col>
        <Col xs={12} md={6}>
          <Statistic title={t('report.updated')} value={totals?.updated ?? 0} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic title={t('report.skipped')} value={totals?.skipped ?? 0} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic
            title={t('report.failed')}
            value={errors}
            valueStyle={errors ? { color: 'var(--ant-color-error)' } : {}}
          />
        </Col>
      </Row>
      <Typography.Title level={5}>{t('report.errors')}</Typography.Title>
      {errors === 0 ? (
        <Alert type="success" showIcon message={t('report.none')} />
      ) : (
        <>
          <Table<RowView>
            size="small"
            rowKey="rowNumber"
            loading={bad.isLoading}
            dataSource={bad.data ?? []}
            pagination={{ pageSize: 10, hideOnSinglePage: true }}
            scroll={{ x: 560 }}
            columns={[
              { title: t('report.line'), dataIndex: 'rowNumber', width: 80 },
              {
                title: t('preview.values'),
                width: 220,
                render: (_: unknown, r) => (
                  <Typography.Text ellipsis style={{ maxWidth: 200 }}>
                    {r.cells.filter(Boolean).slice(0, 3).join(' · ')}
                  </Typography.Text>
                ),
              },
              {
                title: t('report.reason'),
                render: (_: unknown, r) => (
                  <Space direction="vertical" size={2}>
                    {r.errors.map((e, i) => (
                      <Typography.Text key={i} type="danger">
                        {e.fieldLabel ? `${e.fieldLabel} : ` : ''}
                        {e.message}
                      </Typography.Text>
                    ))}
                  </Space>
                ),
              },
            ]}
          />
          <Space direction="vertical" size={4} style={{ marginTop: 12 }}>
            <Button
              type="primary"
              icon={<DownloadOutlined />}
              onClick={() =>
                void importsApi
                  .errorsCsv(jobId, i18n.language)
                  .catch((e: unknown) => void message.error(toMessage(e)))
              }
            >
              {t('report.downloadErrors')}
            </Button>
            <Typography.Text type="secondary">{t('report.downloadHint')}</Typography.Text>
          </Space>
        </>
      )}
      <Space wrap style={{ marginTop: 24 }}>
        <Button type="primary" onClick={onNew}>
          {t('report.newImport')}
        </Button>
        {onHistory && <Button onClick={onHistory}>{t('report.history')}</Button>}
      </Space>
    </div>
  );
}
