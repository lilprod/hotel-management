import { WarningOutlined } from '@ant-design/icons';
import { Alert, App, Flex, Input, Select, Switch, Table, Tag, Typography, theme } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { State } from '../analytics/common';
import { cKeys, cget, cput, qs, type Account, type MappingKind, type MappingRow } from './api';

const KINDS: MappingKind[] = ['DEPARTMENT', 'TAX', 'PAYMENT_METHOD', 'OTHER', 'COMPANY', 'SUPPLIER'];

/**
 * Mappings department → revenue, payment method → treasury, tax → tax account, company / supplier
 * → 411 / 401 + auxiliary, other keys (4111, 419, cash variances…). Those the entries of the
 * month need and lack are highlighted: they block the export and the closing.
 */
export function MappingsPanel({ propertyId, month }: { propertyId: string; month: string }) {
  const { t } = useTranslation('accounting');
  const { token } = theme.useToken();
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const client = useQueryClient();
  const configure = can('accounting.configure') || can('accounting.manage');
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [aux, setAux] = useState<Record<string, string>>({});
  const q = useQuery({
    queryKey: [...cKeys.mappings, propertyId, month],
    queryFn: () => cget<{ items: MappingRow[]; missing: number; blocking: number }>(`/mappings${qs({ propertyId, month })}`),
  });
  const accounts = useQuery({ queryKey: cKeys.accounts, queryFn: () => cget<{ items: Account[] }>('/accounts') });
  const save = useMutation({
    mutationFn: (v: { kind: MappingKind; key: string; accountId: string; auxiliary?: string | null }) => cput('/mappings', v),
    onSuccess: () => {
      void message.success(t('mappings.saved'));
      void client.invalidateQueries({ queryKey: cKeys.all });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const options = (accounts.data?.items ?? [])
    .filter((a) => a.isActive)
    .map((a) => ({ value: a.id, label: `${a.code} — ${a.name}` }));
  const rows = (q.data?.items ?? []).filter((r) => !onlyMissing || !r.mapping);
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      {q.data?.blocking ? (
        <Alert
          type="error"
          showIcon
          style={{ marginBottom: 16 }}
          message={t('mappings.blocking', { count: q.data.blocking })}
          description={t('mappings.blockingHelp')}
        />
      ) : null}
      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">
          {t('mappings.summary', { count: q.data?.items.length ?? 0, missing: q.data?.missing ?? 0 })}
        </Typography.Text>
        <Flex gap={8} align="center">
          <Switch size="small" checked={onlyMissing} onChange={setOnlyMissing} aria-label={t('mappings.onlyMissing')} />
          <Typography.Text>{t('mappings.onlyMissing')}</Typography.Text>
        </Flex>
      </Flex>
      {KINDS.map((kind) => {
        const list = rows.filter((r) => r.kind === kind);
        if (!list.length) return null;
        const needsAux = kind === 'COMPANY' || kind === 'SUPPLIER';
        return (
          <div key={kind} style={{ marginBottom: 20 }}>
            <Typography.Title level={5}>{t(`kinds.${kind}`)}</Typography.Title>
            <Table<MappingRow>
              size="small"
              rowKey={(r) => `${r.kind}:${r.key}`}
              dataSource={list}
              pagination={false}
              scroll={{ x: 760 }}
              onRow={(r) => ({
                style: r.blocking ? { background: token.colorErrorBg } : !r.mapping ? { background: token.colorWarningBg } : undefined,
              })}
              columns={[
                {
                  title: t('mappings.key'),
                  dataIndex: 'label',
                  render: (v: string, r) => (
                    <>
                      {v}{' '}
                      {r.blocking ? (
                        <Tag color="red" icon={<WarningOutlined />}>
                          {t('mappings.blockingTag')}
                        </Tag>
                      ) : !r.mapping ? (
                        <Tag color="orange">{t('mappings.missingTag')}</Tag>
                      ) : null}
                    </>
                  ),
                },
                {
                  title: t('mappings.account'),
                  width: 340,
                  render: (_, r) =>
                    configure ? (
                      <Select
                        showSearch
                        optionFilterProp="label"
                        style={{ width: '100%' }}
                        aria-label={`${t('mappings.account')} ${r.label}`}
                        placeholder={t('mappings.choose')}
                        value={r.mapping?.accountId}
                        options={options}
                        onChange={(accountId: string) =>
                          save.mutate({
                            kind: r.kind,
                            key: r.key,
                            accountId,
                            ...(needsAux ? { auxiliary: aux[`${r.kind}:${r.key}`] ?? r.mapping?.auxiliary ?? null } : {}),
                          })
                        }
                      />
                    ) : r.mapping ? (
                      `${r.mapping.code} — ${r.mapping.name}`
                    ) : (
                      '—'
                    ),
                },
                ...(needsAux
                  ? [
                      {
                        title: t('mappings.auxiliary'),
                        width: 160,
                        render: (_: unknown, r: MappingRow) =>
                          configure ? (
                            <Input
                              aria-label={`${t('mappings.auxiliary')} ${r.label}`}
                              defaultValue={r.mapping?.auxiliary ?? ''}
                              maxLength={20}
                              onChange={(e) => setAux((a) => ({ ...a, [`${r.kind}:${r.key}`]: e.target.value }))}
                              onBlur={(e) => {
                                const v = e.target.value.trim();
                                const accountId = r.mapping?.accountId;
                                if (accountId && v && v !== r.mapping?.auxiliary)
                                  save.mutate({ kind: r.kind, key: r.key, accountId, auxiliary: v });
                              }}
                            />
                          ) : (
                            (r.mapping?.auxiliary ?? '—')
                          ),
                      },
                    ]
                  : []),
                {
                  title: t('mappings.level'),
                  width: 120,
                  render: (_, r) => (r.mapping ? <Tag>{t(`mappings.levels.${r.mapping.level}`)}</Tag> : null),
                },
              ]}
            />
          </div>
        );
      })}
    </State>
  );
}
