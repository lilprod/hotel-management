import { PlusOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { App, Button, Flex, Form, Input, Modal, Switch, Table, Tag, Tooltip, Typography } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { State } from '../analytics/common';
import { cKeys, cget, cpatch, cpost, type Account } from './api';

/** SYSCOHADA chart of the tenant: accounts [À CONFIRMER] flagged, treasury journals, activation. */
export function ChartPanel() {
  const { t } = useTranslation('accounting');
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const client = useQueryClient();
  const configure = can('accounting.configure') || can('accounting.manage');
  const [adding, setAdding] = useState(false);
  const [form] = Form.useForm<{ code: string; name: string; journalCode?: string; toConfirm?: boolean }>();
  const q = useQuery({ queryKey: cKeys.accounts, queryFn: () => cget<{ items: Account[] }>('/accounts') });
  const refresh = () => void client.invalidateQueries({ queryKey: cKeys.all });
  const init = useMutation({
    mutationFn: () => cpost<{ accounts: number; mappings: number }>('/accounts/defaults'),
    onSuccess: (r) => {
      void message.success(t('chart.initDone', { accounts: r.accounts, mappings: r.mappings }));
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const update = useMutation({
    mutationFn: (v: { id: string; isActive: boolean }) => cpatch(`/accounts/${v.id}`, { isActive: v.isActive }),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const create = useMutation({
    mutationFn: (v: { code: string; name: string; journalCode?: string; toConfirm?: boolean }) =>
      cpost('/accounts', { ...v, journalCode: v.journalCode || null }),
    onSuccess: () => {
      setAdding(false);
      form.resetFields();
      refresh();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const items = q.data?.items ?? [];
  const toConfirm = items.filter((a) => a.toConfirm).length;
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">
          {t('chart.summary', { count: items.length, toConfirm })}
        </Typography.Text>
        {configure ? (
          <Flex gap={8}>
            <Button icon={<ThunderboltOutlined />} loading={init.isPending} onClick={() => init.mutate()}>
              {t('chart.init')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setAdding(true)}>
              {t('chart.add')}
            </Button>
          </Flex>
        ) : null}
      </Flex>
      {toConfirm ? (
        <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
          {t('chart.toConfirmHelp')}
        </Typography.Paragraph>
      ) : null}
      <Table<Account>
        size="small"
        rowKey="id"
        dataSource={items}
        pagination={false}
        scroll={{ x: 800 }}
        columns={[
          { title: t('cols.account'), dataIndex: 'code', width: 100, render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
          {
            title: t('cols.name'),
            dataIndex: 'name',
            render: (v: string, a) => (
              <>
                {v}{' '}
                {a.toConfirm ? (
                  <Tooltip title={a.description ?? t('chart.toConfirmHelp')}>
                    <Tag color="gold">{t('chart.toConfirm')}</Tag>
                  </Tooltip>
                ) : null}
              </>
            ),
          },
          { title: t('cols.class'), dataIndex: 'accountClass', width: 80 },
          { title: t('cols.journal'), dataIndex: 'journalCode', width: 100, render: (v: string | null) => (v ? <Tag>{v}</Tag> : '—') },
          { title: t('chart.mappings'), dataIndex: 'mappings', width: 120, align: 'right' },
          {
            title: t('chart.active'),
            dataIndex: 'isActive',
            width: 90,
            render: (v: boolean, a) => (
              <Switch
                size="small"
                checked={v}
                disabled={!configure}
                aria-label={t('chart.active')}
                onChange={(isActive) => update.mutate({ id: a.id, isActive })}
              />
            ),
          },
        ]}
      />
      <Modal
        open={adding}
        title={t('chart.add')}
        onCancel={() => setAdding(false)}
        onOk={() => void form.validateFields().then((v) => create.mutate(v))}
        confirmLoading={create.isPending}
        okText={t('save')}
        cancelText={t('cancel')}
      >
        <Form form={form} layout="vertical">
          <Form.Item name="code" label={t('cols.account')} rules={[{ required: true, pattern: /^[0-9][0-9A-Za-z]{1,19}$/, message: t('chart.codeRule') }]}>
            <Input placeholder="7067" />
          </Form.Item>
          <Form.Item name="name" label={t('cols.name')} rules={[{ required: true, min: 2 }]}>
            <Input />
          </Form.Item>
          <Form.Item name="journalCode" label={t('chart.treasuryJournal')} rules={[{ pattern: /^[A-Z0-9]{1,8}$/ }]}>
            <Input placeholder="BQ2" />
          </Form.Item>
          <Form.Item name="toConfirm" label={t('chart.toConfirm')} valuePropName="checked">
            <Switch />
          </Form.Item>
        </Form>
      </Modal>
    </State>
  );
}
