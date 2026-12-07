import { DownloadOutlined, LockOutlined } from '@ant-design/icons';
import { useQuery } from '@tanstack/react-query';
import { Alert, App as AntApp, Button, Card, Col, Row, Skeleton, Space, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { formatBytes, importsApi, type EntityKey } from './api';
import { importKeys, useImportError } from './hooks';

interface Props {
  onChoose: (entity: EntityKey) => void;
}

/** Step 1: the type of data to import, with the downloadable file templates. */
export function TypeStep({ onChoose }: Props) {
  const { t, i18n } = useTranslation('imports');
  const { message } = AntApp.useApp();
  const toMessage = useImportError();
  const cat = useQuery({
    queryKey: importKeys.catalogue(i18n.language),
    queryFn: () => importsApi.catalogue(i18n.language),
  });

  if (cat.isError) return <Alert type="error" showIcon message={t('loadError')} />;
  if (!cat.data) return <Skeleton active />;
  const { entities, limits } = cat.data;
  const download = (entity: EntityKey, format: 'csv' | 'xlsx') =>
    importsApi.template(entity, format, i18n.language).catch((e: unknown) => void message.error(toMessage(e)));

  return (
    <div>
      <Typography.Title level={4} style={{ marginTop: 0 }}>
        {t('type.heading')}
      </Typography.Title>
      <Typography.Paragraph type="secondary">
        {t('type.limits', { rows: limits.maxRows, size: formatBytes(limits.maxFileBytes) })}{' '}
        {t('type.templateHint')}
      </Typography.Paragraph>
      <Row gutter={[16, 16]}>
        {entities.map((e) => (
          <Col key={e.key} xs={24} md={12} xl={8}>
            <Card
              size="small"
              hoverable={e.available}
              data-testid={`entity-${e.key}`}
              title={
                <Space>
                  {!e.available && <LockOutlined aria-hidden />}
                  {t(`entities.${e.key}.name`)}
                </Space>
              }
              extra={!e.available ? <Tag>{t('type.notInPlan')}</Tag> : null}
              styles={{ body: { display: 'flex', flexDirection: 'column', gap: 12, minHeight: 150 } }}
            >
              <Typography.Text type="secondary" style={{ flex: 1 }}>
                {t(`entities.${e.key}.hint`)}
              </Typography.Text>
              <Space wrap size={[8, 8]}>
                <Button type="primary" disabled={!e.available} onClick={() => onChoose(e.key)}>
                  {t('type.choose')}
                </Button>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => void download(e.key, 'csv')}>
                  {t('type.templateCsv')}
                </Button>
                <Button size="small" icon={<DownloadOutlined />} onClick={() => void download(e.key, 'xlsx')}>
                  {t('type.templateXlsx')}
                </Button>
              </Space>
            </Card>
          </Col>
        ))}
      </Row>
    </div>
  );
}
