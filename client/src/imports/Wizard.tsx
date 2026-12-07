import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Steps } from 'antd';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { importsApi, type EntityKey, type Job, type UploadResult } from './api';
import { FileStep } from './FileStep';
import { importKeys } from './hooks';
import { MappingStep } from './MappingStep';
import { PreviewStep } from './PreviewStep';
import { ReportStep } from './ReportStep';
import { RunStep } from './RunStep';
import { TypeStep } from './TypeStep';

type Stage = 'type' | 'file' | 'mapping' | 'preview' | 'run' | 'report';
const ORDER: Stage[] = ['type', 'file', 'mapping', 'preview', 'run', 'report'];

interface Props {
  onHistory: () => void;
}

/** Import wizard: type → file → columns → check → import → report. */
export function Wizard({ onHistory }: Props) {
  const { t, i18n } = useTranslation('imports');
  const qc = useQueryClient();
  const [stage, setStage] = useState<Stage>('type');
  const [entity, setEntity] = useState<EntityKey | null>(null);
  const [upload, setUpload] = useState<UploadResult | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);

  const cat = useQuery({
    queryKey: importKeys.catalogue(i18n.language),
    queryFn: () => importsApi.catalogue(i18n.language),
  });
  // A job left half way (page closed during a check or a run) is offered back.
  const open = useQuery({
    queryKey: ['imports', 'open-jobs'],
    queryFn: () => importsApi.jobs(10),
    enabled: stage === 'type',
  });
  const pending = open.data?.items.find((j) => ['READY', 'RUNNING', 'VALIDATING'].includes(j.status));

  const reset = useCallback(() => {
    setStage('type');
    setEntity(null);
    setUpload(null);
    setJobId(null);
    void qc.invalidateQueries({ queryKey: ['imports'] });
  }, [qc]);
  const finished = useCallback(() => setStage('report'), []);

  const resumePending = (j: Job) => {
    setEntity(j.entity);
    setJobId(j.id);
    setStage(j.status === 'RUNNING' ? 'run' : 'preview');
  };

  const current = ORDER.indexOf(stage);
  const needsProperty = !!cat.data?.entities.find((e) => e.key === entity)?.needsProperty;

  return (
    <div>
      <Steps
        size="small"
        current={current}
        responsive
        style={{ marginBottom: 24 }}
        items={ORDER.map((s) => ({ title: t(`steps.${s}`) }))}
      />
      {stage === 'type' && pending && (
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message={`${pending.fileName ?? ''} — ${t(`entities.${pending.entity}.name`)}`}
          action={
            <Button size="small" type="primary" onClick={() => resumePending(pending)}>
              {t('run.resume')}
            </Button>
          }
        />
      )}
      {stage === 'type' && (
        <TypeStep
          onChoose={(e) => {
            setEntity(e);
            setStage('file');
          }}
        />
      )}
      {stage === 'file' && entity && (
        <FileStep
          entity={entity}
          needsProperty={needsProperty}
          onBack={reset}
          onUploaded={(r) => {
            setUpload(r);
            setJobId(r.job.id);
            setStage('mapping');
          }}
        />
      )}
      {stage === 'mapping' && entity && upload && (
        <MappingStep
          entity={entity}
          upload={upload}
          onBack={() => setStage('file')}
          onValidated={(job) => {
            setJobId(job.id);
            setStage('preview');
          }}
        />
      )}
      {stage === 'preview' && jobId && (
        <PreviewStep
          jobId={jobId}
          onRemap={() => (upload ? setStage('mapping') : reset())}
          onRestart={reset}
          onStarted={() => setStage('run')}
        />
      )}
      {stage === 'run' && jobId && <RunStep jobId={jobId} onFinished={finished} onCancelled={reset} />}
      {stage === 'report' && jobId && <ReportStep jobId={jobId} onNew={reset} onHistory={onHistory} />}
    </div>
  );
}
