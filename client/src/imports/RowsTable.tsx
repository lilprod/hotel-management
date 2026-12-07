import { useInfiniteQuery } from '@tanstack/react-query';
import { Alert, Button, Space, Table, Tag, Typography } from 'antd';
import { useTranslation } from 'react-i18next';

import { EmptyState } from '@hm/ui';

import { importsApi, type RowView } from './api';
import { importKeys } from './hooks';

const STATUS_COLOR: Record<string, string> = {
  VALID: 'green',
  INVALID: 'red',
  IMPORTED: 'green',
  FAILED: 'red',
  SKIPPED: 'default',
  PENDING: 'default',
};

interface Props {
  jobId: string;
  /** ALL, VALID, INVALID, WARNING, IMPORTED, FAILED, SKIPPED. */
  status: string;
  /** Refetch key: changes when the job is validated again. */
  version?: string;
}

/** Rows of a job with their located, translated messages (errors, warnings, duplicates). */
export function RowsTable({ jobId, status, version }: Props) {
  const { t, i18n } = useTranslation('imports');
  const q = useInfiniteQuery({
    queryKey: [...importKeys.rows(jobId, status, i18n.language), version],
    queryFn: ({ pageParam }) => importsApi.rows(jobId, status, pageParam, i18n.language),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextAfter,
  });
  const rows = q.data?.pages.flatMap((p) => p.items) ?? [];
  const headers = q.data?.pages[0]?.headers ?? [];

  if (q.isError) return <Alert type="error" showIcon message={t('loadError')} />;
  if (!q.isLoading && rows.length === 0)
    return <EmptyState title={t('preview.empty')} />;

  return (
    <div>
      <Table<RowView>
        size="small"
        rowKey="rowNumber"
        loading={q.isLoading}
        pagination={false}
        dataSource={rows}
        scroll={{ x: 720 }}
        columns={[
          { title: t('preview.line'), dataIndex: 'rowNumber', width: 70 },
          {
            title: t('preview.status'),
            width: 120,
            render: (_: unknown, r) => (
              <Tag color={STATUS_COLOR[r.status] ?? 'default'}>
                {r.result ? t(`result.${r.result}`, { defaultValue: t(`status.${r.status}`) }) : t(`status.${r.status}`, { defaultValue: r.status })}
              </Tag>
            ),
          },
          {
            title: t('preview.values'),
            width: 260,
            render: (_: unknown, r) => (
              <Typography.Text ellipsis style={{ maxWidth: 240 }} title={headers.map((h, i) => `${h}: ${r.cells[i] ?? ''}`).join('\n')}>
                {r.cells.filter(Boolean).slice(0, 4).join(' · ')}
              </Typography.Text>
            ),
          },
          {
            title: t('preview.messages'),
            render: (_: unknown, r) => (
              <Space direction="vertical" size={2}>
                {r.errors.map((e, i) => (
                  <Typography.Text key={`e${i}`} type="danger">
                    {e.fieldLabel ? `${e.fieldLabel} : ` : ''}
                    {e.message}
                  </Typography.Text>
                ))}
                {r.warnings.map((w, i) => (
                  <Typography.Text key={`w${i}`} type="warning">
                    {w.fieldLabel ? `${w.fieldLabel} : ` : ''}
                    {w.message}
                  </Typography.Text>
                ))}
                {r.duplicates.map((d, i) => (
                  <Typography.Text key={`d${i}`} type="secondary">
                    {t('preview.dup', {
                      label: d.label,
                      reasons: d.reasons.map((x) => t(`preview.reasons.${x}`, { defaultValue: x })).join(', '),
                    })}
                  </Typography.Text>
                ))}
              </Space>
            ),
          },
        ]}
      />
      {q.hasNextPage && (
        <Button style={{ marginTop: 8 }} loading={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
          {t('preview.more')}
        </Button>
      )}
    </div>
  );
}
