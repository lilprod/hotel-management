import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Button, Checkbox, Form, Input, Radio, Select, Space, Table, Tag, Typography } from 'antd';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  importsApi,
  type CatalogueField,
  type EntityKey,
  type Job,
  type RunOptions,
  type UploadResult,
} from './api';
import { importKeys, useImportError } from './hooks';

interface Props {
  entity: EntityKey;
  upload: UploadResult;
  onValidated: (job: Job) => void;
  onBack: () => void;
}

/** Step 3: column mapping (auto-suggested, saved models), run options, then the validation. */
export function MappingStep({ entity, upload, onValidated, onBack }: Props) {
  const { t, i18n } = useTranslation('imports');
  const toMessage = useImportError();
  const cat = useQuery({
    queryKey: importKeys.catalogue(i18n.language),
    queryFn: () => importsApi.catalogue(i18n.language),
  });
  const models = useQuery({
    queryKey: importKeys.models(entity),
    queryFn: () => importsApi.models(entity),
  });
  const [mapping, setMapping] = useState<Record<string, string>>(upload.suggestedMapping);
  const [options, setOptions] = useState<Partial<RunOptions>>({ duplicates: 'SKIP', existing: 'UPDATE' });
  const [save, setSave] = useState(false);
  const [modelName, setModelName] = useState('');
  const [source, setSource] = useState(upload.suggestedFrom);

  const fields: CatalogueField[] = cat.data?.entities.find((e) => e.key === entity)?.fields ?? [];
  const missing = fields.filter((f) => f.required && !mapping[f.key]);
  const used = Object.values(mapping);
  const reused = new Set(used).size !== used.length;
  const columnLabel = (h: string) => h;

  const run = useMutation({
    mutationFn: () =>
      importsApi.preview(upload.job.id, {
        mapping,
        options,
        ...(save && modelName.trim() ? { saveTemplate: modelName.trim() } : {}),
      }),
    onSuccess: onValidated,
  });

  const set = (key: string, header: string | undefined) => {
    setSource({ kind: 'auto', name: null });
    setMapping((m) => {
      const next = { ...m };
      if (header) next[key] = header;
      else delete next[key];
      return next;
    });
  };

  const samples = useMemo(() => {
    const idx = new Map(upload.headers.map((h, i) => [h, i]));
    return (h: string | undefined) =>
      h === undefined
        ? []
        : upload.sample
            .map((r) => r[idx.get(h) ?? -1] ?? '')
            .filter(Boolean)
            .slice(0, 3);
  }, [upload]);

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t('mapping.heading')}
      </Typography.Title>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        {t('file.detected', {
          name: upload.job.fileName ?? '',
          rows: upload.job.rowCount,
          format: (upload.job.format ?? '').toUpperCase(),
        })}
        {upload.job.format === 'csv' && upload.job.delimiter
          ? ` — ${t('file.detectedCsv', {
              sep: upload.job.delimiter === '\t' ? t('file.separators.tab') : upload.job.delimiter,
              enc: upload.job.encoding ?? '',
            })}`
          : ''}
      </Typography.Paragraph>
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 12 }}
        message={
          source.kind === 'model' ? t('mapping.fromModel', { name: source.name }) : t('mapping.fromAuto')
        }
        description={t('mapping.intro')}
      />
      {(models.data?.items.length ?? 0) > 0 && (
        <Form layout="inline" style={{ marginBottom: 12 }}>
          <Form.Item label={t('mapping.applyModel')}>
            <Select
              style={{ minWidth: 240 }}
              placeholder={t('mapping.applyModel')}
              options={models.data!.items.map((m) => ({ value: m.id, label: m.name }))}
              onChange={(id: string) => {
                const m = models.data!.items.find((x) => x.id === id);
                if (!m) return;
                const ok = Object.fromEntries(
                  Object.entries(m.mapping).filter(([, h]) => upload.headers.includes(h)),
                );
                setMapping(ok);
                setSource({ kind: 'model', name: m.name });
              }}
            />
          </Form.Item>
        </Form>
      )}
      <Table
        size="small"
        rowKey="key"
        pagination={false}
        dataSource={fields}
        scroll={{ x: 640 }}
        columns={[
          {
            title: t('mapping.field'),
            dataIndex: 'label',
            render: (_: string, f: CatalogueField) => (
              <Space size={6} wrap>
                <span>{f.label}</span>
                {f.required && <Tag color="red">{t('mapping.required')}</Tag>}
              </Space>
            ),
          },
          {
            title: t('mapping.column'),
            width: 260,
            render: (_: unknown, f: CatalogueField) => (
              <Select
                allowClear
                showSearch
                style={{ width: '100%' }}
                aria-label={f.label}
                placeholder={t('mapping.ignore')}
                value={mapping[f.key]}
                status={f.required && !mapping[f.key] ? 'error' : undefined}
                options={upload.headers.map((h) => ({ value: h, label: columnLabel(h) }))}
                onChange={(h: string | undefined) => set(f.key, h)}
              />
            ),
          },
          {
            title: t('mapping.sample'),
            responsive: ['md'],
            render: (_: unknown, f: CatalogueField) => (
              <Typography.Text type="secondary" ellipsis style={{ maxWidth: 260 }}>
                {samples(mapping[f.key]).join(' · ')}
              </Typography.Text>
            ),
          },
        ]}
      />

      <Typography.Title level={5} style={{ marginTop: 20 }}>
        {t('mapping.options')}
      </Typography.Title>
      <Form layout="vertical">
        {entity === 'guests' && (
          <Form.Item label={t('mapping.duplicates')}>
            <Radio.Group
              value={options.duplicates}
              onChange={(e) => setOptions((o) => ({ ...o, duplicates: e.target.value as 'SKIP' | 'CREATE' }))}
            >
              <Radio value="SKIP">{t('mapping.duplicatesSkip')}</Radio>
              <Radio value="CREATE">{t('mapping.duplicatesCreate')}</Radio>
            </Radio.Group>
          </Form.Item>
        )}
        <Form.Item label={t('mapping.existing')}>
          <Radio.Group
            value={options.existing}
            onChange={(e) => setOptions((o) => ({ ...o, existing: e.target.value as 'UPDATE' | 'SKIP' }))}
          >
            <Radio value="UPDATE">{t('mapping.existingUpdate')}</Radio>
            <Radio value="SKIP">{t('mapping.existingSkip')}</Radio>
          </Radio.Group>
        </Form.Item>
        <Form.Item>
          <Checkbox checked={save} onChange={(e) => setSave(e.target.checked)}>
            {t('mapping.saveModel')}
          </Checkbox>
          {save && (
            <Input
              style={{ marginTop: 8, maxWidth: 360, display: 'block' }}
              aria-label={t('mapping.modelName')}
              placeholder={t('mapping.modelPlaceholder')}
              maxLength={80}
              value={modelName}
              onChange={(e) => setModelName(e.target.value)}
            />
          )}
        </Form.Item>
      </Form>

      {missing.length > 0 && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 12 }}
          message={t('mapping.missing', { fields: missing.map((f) => f.label).join(', ') })}
        />
      )}
      {reused && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={t('mapping.reused')} />}
      {run.isError && <Alert type="error" showIcon style={{ marginBottom: 12 }} message={toMessage(run.error)} />}
      <Space wrap>
        <Button onClick={onBack}>{t('mapping.back')}</Button>
        <Button
          type="primary"
          loading={run.isPending}
          disabled={missing.length > 0 || reused || (save && !modelName.trim())}
          onClick={() => run.mutate()}
        >
          {t('mapping.validate')}
        </Button>
      </Space>
    </div>
  );
}
