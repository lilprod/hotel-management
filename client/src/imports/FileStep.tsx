import { InboxOutlined } from '@ant-design/icons';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Alert, Button, Space, Typography, Upload } from 'antd';
import { useTranslation } from 'react-i18next';

import { usePropertyId } from '../pages/settings/PropertyContext';
import { api, type Items, type Property } from '../pages/settings/api';

import { formatBytes, importsApi, type EntityKey, type UploadResult } from './api';
import { importKeys, useImportError } from './hooks';

interface Props {
  entity: EntityKey;
  needsProperty: boolean;
  onUploaded: (r: UploadResult) => void;
  onBack: () => void;
}

/** Step 2: upload of the CSV / XLSX file (analysed by the server: separator, encoding, rows). */
export function FileStep({ entity, needsProperty, onUploaded, onBack }: Props) {
  const { t, i18n } = useTranslation('imports');
  const toMessage = useImportError();
  const propertyId = usePropertyId();
  const props = useQuery({
    queryKey: ['properties'],
    queryFn: () => api<Items<Property>>('GET', '/lodging/properties'),
    enabled: needsProperty,
  });
  const cat = useQuery({
    queryKey: importKeys.catalogue(i18n.language),
    queryFn: () => importsApi.catalogue(i18n.language),
  });
  const limits = cat.data?.limits;
  const upload = useMutation({
    mutationFn: (file: File) => importsApi.upload(entity, file, needsProperty ? propertyId : null),
    onSuccess: onUploaded,
  });
  const propertyName = props.data?.items.find((p) => p.id === propertyId)?.name;
  const blocked = needsProperty && !propertyId;

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t('file.heading')} — {t(`entities.${entity}.name`)}
      </Typography.Title>
      {needsProperty &&
        (propertyId ? (
          <Typography.Paragraph type="secondary">
            {t('file.property', { name: propertyName ?? '…' })}
          </Typography.Paragraph>
        ) : (
          <Alert type="warning" showIcon message={t('file.noProperty')} style={{ marginBottom: 12 }} />
        ))}
      <Upload.Dragger
        name="file"
        multiple={false}
        maxCount={1}
        showUploadList={false}
        accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        disabled={blocked || upload.isPending}
        beforeUpload={(file) => {
          // The server checks size, rows and format: one source for the refusal messages.
          upload.reset();
          upload.mutate(file);
          return false;
        }}
      >
        <p className="ant-upload-drag-icon">
          <InboxOutlined />
        </p>
        <p className="ant-upload-text">{upload.isPending ? t('file.uploading') : t('file.drop')}</p>
        <p className="ant-upload-hint">
          {t('file.formats')}
          {limits
            ? ` ${t('type.limits', { rows: limits.maxRows, size: formatBytes(limits.maxFileBytes) })}`
            : ''}
        </p>
      </Upload.Dragger>
      {upload.isError && (
        <Alert
          type="error"
          showIcon
          style={{ marginTop: 12 }}
          message={t('file.failed')}
          description={toMessage(upload.error)}
        />
      )}
      <Space style={{ marginTop: 16 }}>
        <Button onClick={onBack}>{t('mapping.back')}</Button>
      </Space>
    </div>
  );
}
