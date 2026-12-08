import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Col,
  Popconfirm,
  Progress,
  Row,
  Space,
  Statistic,
  Typography,
} from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { importsApi } from './api';
import { importKeys, useImportError, useJob } from './hooks';

interface Props {
  jobId: string;
  onFinished: () => void;
  onCancelled: () => void;
}

/** Step 5: real import running in the background, with live progress (Socket.io + polling). */
export function RunStep({ jobId, onFinished, onCancelled }: Props) {
  const { t } = useTranslation('imports');
  const { message } = AntApp.useApp();
  const qc = useQueryClient();
  const toMessage = useImportError();
  const { job, live } = useJob(jobId, { untilFinished: true });

  const [stopRequested, setStopRequested] = useState(false);

  useEffect(() => {
    if (job?.status === 'COMPLETED') onFinished();
    // A real import stopped on request has a report (rows already imported are kept).
    if (job?.status === 'CANCELLED') (job.totals?.phase === 'LIVE' ? onFinished : onCancelled)();
  }, [job?.status, job?.totals?.phase, onFinished, onCancelled]);

  const refresh = () => void qc.invalidateQueries({ queryKey: importKeys.job(jobId) });
  const resume = useMutation({
    mutationFn: () => importsApi.resume(jobId),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const cancel = useMutation({
    mutationFn: () => importsApi.cancel(jobId),
    onSuccess: (r) => {
      if (r.cancelRequested) setStopRequested(true);
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  // Counters of an earlier phase (validation, simulation) are not the progress of the real run.
  const totals = job?.totals?.phase === 'LIVE' ? job.totals : null;
  const total = live?.total ?? totals?.total ?? job?.rowCount ?? 0;
  const done = Math.min(total, live?.processed ?? totals?.processed ?? 0);
  const percent = total ? Math.round((done / total) * 100) : 0;
  const stopped = job?.status === 'RUNNING' && !!job.error;

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t('run.heading')}
      </Typography.Title>
      <Progress
        percent={percent}
        status={stopped ? 'exception' : 'active'}
        aria-label={t('run.live')}
      />
      <Typography.Paragraph type="secondary">
        {t('run.progress', { done, total })}
      </Typography.Paragraph>
      <Row gutter={[16, 16]} style={{ marginBottom: 16 }}>
        <Col xs={12} md={6}>
          <Statistic title={t('run.created')} value={live?.created ?? totals?.created ?? 0} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic title={t('run.updated')} value={live?.updated ?? totals?.updated ?? 0} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic title={t('run.skipped')} value={live?.skipped ?? totals?.skipped ?? 0} />
        </Col>
        <Col xs={12} md={6}>
          <Statistic title={t('run.failed')} value={live?.failed ?? totals?.failed ?? 0} />
        </Col>
      </Row>
      {stopped ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('run.stopped', { error: job?.error ?? '' })}
          action={
            <Space>
              <Button type="primary" loading={resume.isPending} onClick={() => resume.mutate()}>
                {t('run.resume')}
              </Button>
              <Button danger loading={cancel.isPending} onClick={() => cancel.mutate()}>
                {t('run.cancel')}
              </Button>
            </Space>
          }
        />
      ) : stopRequested ? (
        <Alert type="warning" showIcon message={t('run.stopRequested')} />
      ) : (
        <Alert
          type="info"
          showIcon
          message={t('run.keepOpen')}
          action={
            <Popconfirm
              title={t('run.stopConfirm')}
              description={t('run.stopConfirmText')}
              okText={t('run.stop')}
              okButtonProps={{ danger: true }}
              cancelText={t('run.no')}
              onConfirm={() => cancel.mutate()}
            >
              <Button danger size="small" loading={cancel.isPending}>
                {t('run.stop')}
              </Button>
            </Popconfirm>
          }
        />
      )}
    </div>
  );
}
