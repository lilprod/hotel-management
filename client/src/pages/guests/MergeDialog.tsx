import { SwapOutlined } from '@ant-design/icons';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Flex,
  Modal,
  Popconfirm,
  Radio,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../../auth/useApiError';
import { post } from '../../reservations/api';
import { crmKeys } from './api';
import type { DuplicateGuest, MergeableField, MergePreview } from './api';

const { Text } = Typography;

interface MergeDialogProps {
  open: boolean;
  /** Profile that disappears (kept hidden, linked to the target). */
  sourceId: string;
  /** Profile that stays and receives everything. */
  targetId: string;
  onClose: () => void;
  onMerged: (targetId: string) => void;
}

function GuestSummary({ side, g }: { side: 'source' | 'target'; g: DuplicateGuest }) {
  const { t } = useTranslation('crm');
  return (
    <div style={{ flex: '1 1 220px', minWidth: 0 }} data-testid={`merge-${side}`}>
      <Tag color={side === 'target' ? 'green' : 'default'}>{t(`merge.${side}`)}</Tag>
      <div>
        <strong>
          {g.lastName.toUpperCase()} {g.firstName}
        </strong>
      </div>
      <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
        {[g.email, g.phone].filter(Boolean).join(' · ') || '—'}
      </Text>
      <div>{t('merge.reservations', { count: g.reservations })}</div>
    </div>
  );
}

/**
 * Merge of two guest files with a preview (OP-33): what moves, which values conflict (the target is
 * kept unless the source is chosen), what is united or summed. Nothing is written before the
 * confirmation; the merge itself is one transaction on the server.
 */
export function MergeDialog({ open, sourceId, targetId, onClose, onMerged }: MergeDialogProps) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [swapped, setSwapped] = useState(false);
  const [useSource, setUseSource] = useState<MergeableField[]>([]);
  const [useSourcePrefs, setUseSourcePrefs] = useState<string[]>([]);
  const source = swapped ? targetId : sourceId;
  const target = swapped ? sourceId : targetId;
  const body = {
    sourceId: source,
    targetId: target,
    ...(useSource.length ? { useSource } : {}),
    ...(useSourcePrefs.length ? { useSourcePreferences: useSourcePrefs } : {}),
  };

  const preview = useQuery({
    queryKey: ['crm', 'merge-preview', body],
    queryFn: () => post<MergePreview>('/guests/merge/preview', body),
    enabled: open,
    staleTime: 0,
    placeholderData: keepPreviousData,
  });
  const merge = useMutation({
    mutationFn: () => post<unknown>('/guests/merge', body),
    onSuccess: () => {
      void message.success(t('merge.done'));
      void qc.invalidateQueries({ queryKey: crmKeys.guests });
      void qc.invalidateQueries({ queryKey: crmKeys.duplicates });
      void qc.invalidateQueries({ queryKey: ['crm', 'guest'] });
      onMerged(target);
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  const swap = () => {
    setSwapped((s) => !s);
    setUseSource([]);
    setUseSourcePrefs([]);
  };
  const r = preview.data?.report;
  const moved = r ? Object.entries(r.moved).filter(([, n]) => n > 0) : [];

  const choice = (
    value: 'target' | 'source',
    onChange: (v: 'target' | 'source') => void,
    label: string,
  ) => (
    <Radio.Group
      size="small"
      optionType="button"
      aria-label={label}
      value={value}
      onChange={(e) => onChange(e.target.value as 'target' | 'source')}
      options={[
        { value: 'target', label: t('merge.keepTarget') },
        { value: 'source', label: t('merge.useSource') },
      ]}
    />
  );

  return (
    <Modal
      open={open}
      title={t('merge.title')}
      onCancel={onClose}
      width={720}
      style={{ maxWidth: 'calc(100vw - 16px)' }}
      destroyOnHidden
      footer={
        <Flex justify="end" gap={8} wrap>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Popconfirm
            title={t('merge.confirmTitle')}
            description={t('merge.confirmText')}
            okText={t('merge.confirm')}
            cancelText={t('common.cancel')}
            onConfirm={() => merge.mutate()}
            disabled={!r}
          >
            <Button type="primary" danger disabled={!r} loading={merge.isPending}>
              {t('merge.confirm')}
            </Button>
          </Popconfirm>
        </Flex>
      }
    >
      <Flex vertical gap={16}>
        <Text type="secondary">{t('merge.intro')}</Text>
        {preview.isError ? (
          <Alert
            type="error"
            showIcon
            message={toMessage(preview.error)}
            action={
              <Button size="small" onClick={() => void preview.refetch()}>
                {t('common.retry')}
              </Button>
            }
          />
        ) : null}
        {preview.isLoading || !preview.data ? (
          preview.isError ? null : (
            <Skeleton active paragraph={{ rows: 5 }} />
          )
        ) : (
          <>
            <Flex gap={16} wrap align="flex-start">
              <GuestSummary side="source" g={preview.data.source} />
              <Button icon={<SwapOutlined />} onClick={swap} aria-label={t('merge.swap')} />
              <GuestSummary side="target" g={preview.data.target} />
            </Flex>

            <div>
              <Text strong>{t('merge.moved')}</Text>
              {moved.length ? (
                <ul data-testid="merge-moved" style={{ margin: '4px 0', paddingLeft: 20 }}>
                  {moved.map(([table, n]) => (
                    <li key={table}>
                      {t(`merge.tables.${table}`, { defaultValue: table })} : {n}
                    </li>
                  ))}
                </ul>
              ) : (
                <div>{t('merge.nothingMoved')}</div>
              )}
            </div>

            {r && (r.fieldConflicts.length > 0 || r.preferences.conflicts.length > 0) ? (
              <div data-testid="merge-conflicts">
                <Text strong>{t('merge.conflicts')}</Text>
                <Table
                  size="small"
                  pagination={false}
                  rowKey="id"
                  scroll={{ x: 'max-content' }}
                  columns={[
                    { title: t('merge.value'), dataIndex: 'label' },
                    { title: t('merge.resolution'), dataIndex: 'control' },
                  ]}
                  dataSource={[
                    ...r.fieldConflicts.map((c) => ({
                      id: `f-${c.field}`,
                      label: t(`merge.fields.${c.field}`, { defaultValue: c.field }),
                      control: choice(
                        c.kept,
                        (v) =>
                          setUseSource((cur) =>
                            v === 'source'
                              ? [...cur, c.field as MergeableField]
                              : cur.filter((f) => f !== c.field),
                          ),
                        t(`merge.fields.${c.field}`, { defaultValue: c.field }),
                      ),
                    })),
                    ...r.preferences.conflicts.map((c) => ({
                      id: `p-${c.key}`,
                      label: t('merge.preference', {
                        key: t(`preferences.keys.${c.key}`, { defaultValue: c.key }),
                      }),
                      control: choice(
                        c.kept,
                        (v) =>
                          setUseSourcePrefs((cur) =>
                            v === 'source' ? [...cur, c.key] : cur.filter((k) => k !== c.key),
                          ),
                        c.key,
                      ),
                    })),
                  ]}
                />
              </div>
            ) : null}

            {r ? (
              <Space direction="vertical" size={4}>
                {r.filledFields.length ? (
                  <Text>
                    {t('merge.filled', {
                      fields: r.filledFields
                        .map((f) => t(`merge.fields.${f}`, { defaultValue: f }))
                        .join(', '),
                    })}
                  </Text>
                ) : null}
                {r.preferences.united.length ? <Text>{t('merge.united')}</Text> : null}
                {r.loyalty.summed.length ? (
                  <Text>
                    {t('merge.loyaltySummed', {
                      points: r.loyalty.summed.reduce((s, x) => s + x.points, 0),
                    })}
                  </Text>
                ) : null}
                {r.portalAccount === 'source_disabled' ? (
                  <Text>{t('merge.portalDisabled')}</Text>
                ) : null}
                {r.blacklist === 'inherited' ? (
                  <Alert type="warning" showIcon message={t('merge.blacklistInherited')} />
                ) : null}
              </Space>
            ) : null}
          </>
        )}
      </Flex>
    </Modal>
  );
}
