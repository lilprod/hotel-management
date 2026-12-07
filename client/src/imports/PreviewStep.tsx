import { DownloadOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Alert, App as AntApp, Button, Col, Progress, Row, Segmented, Space, Statistic, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { importsApi, type Job } from './api';
import { importKeys, useImportError, useJob } from './hooks';
import { RowsTable } from './RowsTable';

interface Props {
  jobId: string;
  onRemap: () => void;
  onRestart: () => void;
  onStarted: () => void;
}

/** Step 4: row by row validation (errors, warnings, duplicates), simulation and launch. */
export function PreviewStep({ jobId, onRemap, onRestart, onStarted }: Props) {
  const { t, i18n } = useTranslation('imports');
  const { modal, message } = AntApp.useApp();
  const qc = useQueryClient();
  const toMessage = useImportError();
  const { job, live } = useJob(jobId);
  const [filter, setFilter] = useState('ALL');
  const [simulated, setSimulated] = useState(false);

  const simulate = useMutation({
    mutationFn: () => importsApi.run(jobId, true),
    onSuccess: () => {
      setSimulated(true);
      void qc.invalidateQueries({ queryKey: importKeys.job(jobId) });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const start = useMutation({
    mutationFn: () => importsApi.run(jobId, false),
    onSuccess: () => onStarted(),
    onError: (e) => void message.error(toMessage(e)),
  });

  const validating = !job || job.status === 'VALIDATING' || job.status === 'PENDING';
  const totals = job?.totals;
  const done = live?.processed ?? totals?.processed ?? 0;
  const total = live?.total ?? totals?.total ?? job?.rowCount ?? 0;

  if (validating)
    return (
      <div>
        <Typography.Title level={4} style={{ marginTop: 0 }}>
          {t('preview.heading')}
        </Typography.Title>
        <Typography.Paragraph>{t('preview.validating')}</Typography.Paragraph>
        <Progress percent={total ? Math.round((done / total) * 100) : 0} status="active" />
      </div>
    );

  const valid = totals?.valid ?? 0;
  const invalid = totals?.invalid ?? 0;
  const confirm = () =>
    modal.confirm({
      title: t('preview.runConfirm', { count: valid }),
      content: t('preview.runConfirmText'),
      okText: t('preview.run', { count: valid }),
      cancelText: t('mapping.back'),
      onOk: () => start.mutateAsync().then(() => undefined),
    });
  const sim = totals?.phase === 'DRY_RUN' && simulated ? totals : null;

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t('preview.heading')}
      </Typography.Title>
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={4}>
          <Statistic title={t('preview.rows')} value={totals?.total ?? 0} />
        </Col>
        <Col xs={12} md={4}>
          <Statistic title={t('preview.valid')} value={valid} valueStyle={{ color: 'var(--ant-color-success)' }} />
        </Col>
        <Col xs={12} md={4}>
          <Statistic
            title={t('preview.invalid')}
            value={invalid}
            valueStyle={invalid ? { color: 'var(--ant-color-error)' } : {}}
          />
        </Col>
        <Col xs={12} md={4}>
          <Statistic title={t('preview.warnings')} value={totals?.warnings ?? 0} />
        </Col>
        <Col xs={12} md={4}>
          <Statistic title={t('preview.created')} value={totals?.wouldCreate ?? 0} />
        </Col>
        <Col xs={12} md={4}>
          <Statistic
            title={`${t('preview.updated')} / ${t('preview.skipped')}`}
            value={`${totals?.wouldUpdate ?? 0} / ${totals?.wouldSkip ?? 0}`}
          />
        </Col>
      </Row>
      {sim && (
        <Alert
          type="success"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('preview.simulated', {
            create: sim.wouldCreate,
            update: sim.wouldUpdate,
            skip: sim.wouldSkip,
            invalid: sim.invalid,
          })}
        />
      )}
      {valid === 0 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={t('preview.noValid')} />}
      <Space wrap style={{ marginBottom: 12 }}>
        <Typography.Text>{t('preview.filter')}</Typography.Text>
        <Segmented
          value={filter}
          onChange={(v) => setFilter(String(v))}
          options={[
            { value: 'ALL', label: t('preview.all') },
            { value: 'INVALID', label: t('preview.onlyInvalid') },
            { value: 'WARNING', label: t('preview.onlyWarnings') },
            { value: 'VALID', label: t('preview.onlyValid') },
          ]}
        />
        {invalid > 0 && (
          <Button
            icon={<DownloadOutlined />}
            onClick={() => void importsApi.errorsCsv(jobId, i18n.language).catch((e: unknown) => void message.error(toMessage(e)))}
          >
            {t('preview.downloadErrors')}
          </Button>
        )}
      </Space>
      <RowsTable jobId={jobId} status={filter} version={`${job?.totals?.phase}-${job?.totals?.valid}`} />
      <Space wrap style={{ marginTop: 16 }}>
        <Button onClick={onRemap}>{t('preview.remap')}</Button>
        <Button onClick={onRestart}>{t('preview.retry')}</Button>
        <Button loading={simulate.isPending} disabled={valid === 0} onClick={() => simulate.mutate()}>
          {t('preview.simulate')}
        </Button>
        <Button type="primary" loading={start.isPending} disabled={valid === 0} onClick={confirm}>
          {t('preview.run', { count: valid })}
        </Button>
      </Space>
    </div>
  );
}

export type { Job };
