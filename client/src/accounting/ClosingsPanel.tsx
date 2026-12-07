import { CheckCircleFilled, CloseCircleFilled, LockOutlined, UnlockOutlined } from '@ant-design/icons';
import { Alert, App, Button, Drawer, Form, Input, List, Modal, Space, Table, Tag, Timeline, Typography, theme } from 'antd';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { State } from '../analytics/common';
import { money } from '../analytics/format';
import { cKeys, cget, cpost, monthText, qs, type Check, type CheckResponse, type ClosingMonth, type ClosingsResponse } from './api';

function dateTime(iso: string, lang: string) {
  return new Intl.DateTimeFormat(lang, { dateStyle: 'short', timeStyle: 'short', timeZone: 'Africa/Lome' }).format(new Date(iso));
}

/** Items of a failed check, as text. */
function checkItems(c: Check, t: TFunction<'accounting'>, lang: string): string[] {
  switch (c.key) {
    case 'DAYS_AUDITED': {
      const days = c.items as string[];
      return days.length > 6 ? [...days.slice(0, 6), t('closings.more', { count: days.length - 6 })] : days;
    }
    case 'CASH_SESSIONS':
      return (c.items as { user: string; openedAt: string }[]).map((s) => `${s.user} — ${dateTime(s.openedAt, lang)}`);
    case 'MAPPINGS':
      return (c.items as { kind: string; label: string }[]).map((m) => `${t(`kinds.${m.kind}`)} : ${m.label}`);
    case 'PREVIOUS_CLOSED':
      return (c.items as string[]).map((m) => monthText(m, lang));
    case 'BALANCED':
      return c.items as string[];
    default:
      return [];
  }
}

function CheckDrawer({ propertyId, month, onClose }: { propertyId: string; month: string | null; onClose: () => void }) {
  const { t, i18n } = useTranslation('accounting');
  const { token } = theme.useToken();
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const client = useQueryClient();
  const q = useQuery({
    queryKey: [...cKeys.closings, 'check', propertyId, month],
    queryFn: () => cget<CheckResponse>(`/closings/check${qs({ propertyId, month })}`),
    enabled: !!month,
  });
  const close = useMutation({
    mutationFn: () => cpost('/closings', { propertyId, month }),
    onSuccess: () => {
      void message.success(t('closings.closed', { month: month ? monthText(month, i18n.language) : '' }));
      void client.invalidateQueries({ queryKey: cKeys.all });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const d = q.data;
  return (
    <Drawer
      open={!!month}
      onClose={onClose}
      width={520}
      title={month ? t('closings.checkTitle', { month: monthText(month, i18n.language) }) : ''}
      extra={
        can('accounting.close') ? (
          <Button type="primary" icon={<LockOutlined />} disabled={!d?.ok} loading={close.isPending} onClick={() => close.mutate()}>
            {t('closings.close')}
          </Button>
        ) : null
      }
    >
      <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
        {d ? (
          <>
            <Alert
              type={d.ok ? 'success' : 'warning'}
              showIcon
              style={{ marginBottom: 16 }}
              message={t(d.ok ? 'closings.ready' : 'closings.notReady')}
              description={t('closings.lockHelp')}
            />
            <List
              dataSource={d.checks}
              renderItem={(c) => {
                const items = c.ok ? [] : checkItems(c, t, i18n.language);
                return (
                  <List.Item>
                    <List.Item.Meta
                      avatar={
                        c.ok ? (
                          <CheckCircleFilled style={{ color: token.colorSuccess, fontSize: 18 }} />
                        ) : (
                          <CloseCircleFilled style={{ color: token.colorError, fontSize: 18 }} />
                        )
                      }
                      title={t(`checks.${c.key}`)}
                      description={items.length ? items.join(' · ') : null}
                    />
                  </List.Item>
                );
              }}
            />
            <Typography.Paragraph type="secondary">
              {t('closings.summary', { count: d.entryCount, debit: money(d.totals.debit), credit: money(d.totals.credit) })}
            </Typography.Paragraph>
          </>
        ) : null}
      </State>
    </Drawer>
  );
}

/** Monthly closing (EX-55): state of each month, controls, closing, reopening (sensitive, motive). */
export function ClosingsPanel({ propertyId, onPick }: { propertyId: string; onPick: (m: string) => void }) {
  const { t, i18n } = useTranslation('accounting');
  const { can } = useCan();
  const { message } = App.useApp();
  const toMessage = useApiError();
  const client = useQueryClient();
  const [checking, setChecking] = useState<string | null>(null);
  const [reopening, setReopening] = useState<string | null>(null);
  const [form] = Form.useForm<{ reason: string }>();
  const q = useQuery({
    queryKey: [...cKeys.closings, propertyId],
    queryFn: () => cget<ClosingsResponse>(`/closings${qs({ propertyId })}`),
  });
  const reopen = useMutation({
    mutationFn: (v: { month: string; reason: string }) => cpost('/closings/reopen', { propertyId, ...v }),
    onSuccess: () => {
      void message.success(t('closings.reopened'));
      void client.invalidateQueries({ queryKey: cKeys.all });
      setReopening(null);
      form.resetFields();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <State loading={q.isLoading} error={q.error} onRetry={() => void q.refetch()}>
      <Typography.Paragraph type="secondary">{t('closings.help')}</Typography.Paragraph>
      <Table<ClosingMonth>
        size="small"
        rowKey="month"
        dataSource={q.data?.items ?? []}
        pagination={false}
        scroll={{ x: 900 }}
        expandable={{
          rowExpandable: (r) => r.history.length > 0,
          expandedRowRender: (r) => (
            <Timeline
              style={{ marginTop: 12, marginBottom: -24 }}
              items={r.history.map((h) => ({
                color: h.action === 'CLOSE' ? 'green' : 'orange',
                children: (
                  <>
                    <strong>{t(`closings.actions.${h.action}`)}</strong> — {t('closings.revision', { n: h.revision })} · {h.author ?? '—'} ·{' '}
                    {dateTime(h.at, i18n.language)}
                    {h.reason ? <div>{t('closings.reason')} : {h.reason}</div> : null}
                    {h.entriesHash ? (
                      <div>
                        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                          {t('closings.hash')} {h.entriesHash.slice(0, 16)}…
                        </Typography.Text>
                      </div>
                    ) : null}
                  </>
                ),
              }))}
            />
          ),
        }}
        columns={[
          {
            title: t('cols.period'),
            dataIndex: 'month',
            render: (v: string) => (
              <Button type="link" style={{ padding: 0 }} onClick={() => onPick(v)}>
                {monthText(v, i18n.language)}
              </Button>
            ),
          },
          {
            title: t('closings.state'),
            dataIndex: 'status',
            width: 140,
            render: (v: ClosingMonth['status'], r) =>
              v === 'CLOSED' ? (
                <Tag color="green" icon={<LockOutlined />}>
                  {t('status.CLOSED')}
                </Tag>
              ) : v === 'REOPENED' ? (
                <Tag color="orange" icon={<UnlockOutlined />}>
                  {t('status.REOPENED')}
                </Tag>
              ) : (
                <Tag>{t(r.ended ? 'status.OPEN' : 'status.CURRENT')}</Tag>
              ),
          },
          {
            title: t('closings.by'),
            width: 220,
            render: (_, r) =>
              r.latest ? (
                <>
                  {r.latest.author ?? '—'}{' '}
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    {dateTime(r.latest.at, i18n.language)}
                  </Typography.Text>
                </>
              ) : (
                '—'
              ),
          },
          { title: t('entries.count'), width: 100, align: 'right', render: (_, r) => (r.status === 'CLOSED' ? r.latest?.entryCount : '—') },
          {
            title: t('cols.debit'),
            width: 150,
            align: 'right',
            render: (_, r) => (r.status === 'CLOSED' && r.latest ? money(r.latest.totalDebit) : '—'),
          },
          {
            title: '',
            width: 200,
            render: (_, r) => (
              <Space>
                {r.status !== 'CLOSED' && r.ended ? (
                  <Button size="small" icon={<LockOutlined />} onClick={() => setChecking(r.month)}>
                    {t(can('accounting.close') ? 'closings.checkAndClose' : 'closings.check')}
                  </Button>
                ) : null}
                {r.status === 'CLOSED' && can('accounting.reopen') ? (
                  <Button size="small" danger icon={<UnlockOutlined />} onClick={() => setReopening(r.month)}>
                    {t('closings.reopen')}
                  </Button>
                ) : null}
              </Space>
            ),
          },
        ]}
      />
      <CheckDrawer propertyId={propertyId} month={checking} onClose={() => setChecking(null)} />
      <Modal
        open={!!reopening}
        title={reopening ? t('closings.reopenTitle', { month: monthText(reopening, i18n.language) }) : ''}
        okText={t('closings.reopen')}
        okButtonProps={{ danger: true }}
        cancelText={t('cancel')}
        confirmLoading={reopen.isPending}
        onCancel={() => setReopening(null)}
        onOk={() => void form.validateFields().then((v) => reopening && reopen.mutate({ month: reopening, reason: v.reason }))}
      >
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={t('closings.reopenWarning')} />
        <Form form={form} layout="vertical">
          <Form.Item name="reason" label={t('closings.reason')} rules={[{ required: true, min: 10, message: t('closings.reasonRule') }]}>
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </Modal>
    </State>
  );
}
