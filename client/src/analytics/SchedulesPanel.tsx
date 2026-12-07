import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { App as AntApp, Button, Card, Checkbox, Flex, Form, Input, Modal, Popconfirm, Select, Switch, Table, Tag, Typography } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { aKeys, adel, aget, apatch, apost, qs, useCatalogue } from './api';
import type { Delivery, Recipient, Schedule } from './api';
import { Locked, State } from './common';
import { rangeText } from './format';

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

interface FormValues {
  name: string;
  reportKey: string;
  frequency: 'DAILY' | 'WEEKLY' | 'MONTHLY';
  weekday?: number;
  monthDay?: number;
  sendTime: string;
  formats: ('csv' | 'xlsx' | 'pdf')[];
  locale: 'fr' | 'en';
  recipientUserIds: string[];
}

function useStamp() {
  const { i18n } = useTranslation('analytics');
  return (iso: string | null, timeZone: string) =>
    iso
      ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(new Date(iso))
      : '—';
}

function ScheduleForm({
  open,
  onClose,
  propertyId,
  editing,
}: {
  open: boolean;
  onClose: () => void;
  propertyId: string;
  editing: Schedule | null;
}) {
  const { t } = useTranslation('analytics');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const [form] = Form.useForm<FormValues>();
  const cat = useCatalogue();
  const recipients = useQuery({
    queryKey: aKeys.recipients,
    queryFn: () => aget<Recipient[]>('/schedules/recipients'),
    enabled: open,
  });
  const frequency = Form.useWatch('frequency', form) ?? editing?.frequency ?? 'WEEKLY';
  const save = useMutation({
    mutationFn: (v: FormValues) => {
      const body = {
        ...v,
        propertyId,
        weekday: v.frequency === 'WEEKLY' ? v.weekday : undefined,
        monthDay: v.frequency === 'MONTHLY' ? v.monthDay : undefined,
      };
      return editing ? apatch(`/schedules/${editing.id}`, body) : apost('/schedules', body);
    },
    onSuccess: () => {
      void message.success(t('schedules.saved'));
      void qc.invalidateQueries({ queryKey: aKeys.schedules });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const reports = (cat.data ?? []).filter((r) => r.allowed);
  return (
    <Modal
      open={open}
      onCancel={onClose}
      destroyOnHidden
      title={editing ? t('schedules.edit') : t('schedules.new')}
      okText={t('schedules.save')}
      cancelText={t('cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      afterOpenChange={(o) => {
        if (o)
          form.setFieldsValue(
            editing
              ? {
                  name: editing.name,
                  reportKey: editing.reportKey,
                  frequency: editing.frequency,
                  weekday: editing.weekday ?? 1,
                  monthDay: editing.monthDay ?? 1,
                  sendTime: editing.sendTime,
                  formats: editing.formats,
                  locale: editing.locale as 'fr' | 'en',
                  recipientUserIds: editing.recipientUserIds,
                }
              : { frequency: 'WEEKLY', weekday: 1, monthDay: 1, sendTime: '07:00', formats: ['pdf'], locale: 'fr' },
          );
      }}
    >
      <Form form={form} layout="vertical" requiredMark={false}>
        <Form.Item name="name" label={t('schedules.name')} rules={[{ required: true, max: 120 }]}>
          <Input />
        </Form.Item>
        <Form.Item name="reportKey" label={t('schedules.report')} rules={[{ required: true }]}>
          <Select options={reports.map((r) => ({ value: r.key, label: t(`report.${r.key}`) }))} />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item name="frequency" label={t('schedules.frequency')} style={{ flex: '1 1 140px' }}>
            <Select
              options={(['DAILY', 'WEEKLY', 'MONTHLY'] as const).map((f) => ({ value: f, label: t(`schedules.freq.${f}`) }))}
            />
          </Form.Item>
          {frequency === 'WEEKLY' ? (
            <Form.Item name="weekday" label={t('schedules.weekday')} style={{ flex: '1 1 140px' }}>
              <Select options={WEEKDAYS.map((d) => ({ value: d, label: t(`schedules.day.${d}`) }))} />
            </Form.Item>
          ) : null}
          {frequency === 'MONTHLY' ? (
            <Form.Item name="monthDay" label={t('schedules.monthDay')} style={{ flex: '1 1 140px' }}>
              <Select options={Array.from({ length: 28 }, (_, i) => ({ value: i + 1, label: String(i + 1) }))} />
            </Form.Item>
          ) : null}
          <Form.Item
            name="sendTime"
            label={t('schedules.time')}
            style={{ flex: '1 1 120px' }}
            rules={[{ required: true, pattern: /^([01]\d|2[0-3]):[0-5]\d$/, message: 'HH:MM' }]}
          >
            <Input placeholder="07:00" />
          </Form.Item>
        </Flex>
        <Form.Item name="formats" label={t('schedules.formats')} rules={[{ required: true, type: 'array', min: 1 }]}>
          <Checkbox.Group
            options={[
              { value: 'pdf', label: 'PDF' },
              { value: 'xlsx', label: 'Excel' },
              { value: 'csv', label: 'CSV' },
            ]}
          />
        </Form.Item>
        <Form.Item name="locale" label={t('export.language')}>
          <Select options={[{ value: 'fr', label: 'Français' }, { value: 'en', label: 'English' }]} />
        </Form.Item>
        <Form.Item name="recipientUserIds" label={t('schedules.recipients')} rules={[{ required: true, type: 'array', min: 1 }]}>
          <Select
            mode="multiple"
            loading={recipients.isLoading}
            optionFilterProp="label"
            options={(recipients.data ?? []).map((u) => ({ value: u.id, label: `${u.name} · ${u.email}` }))}
          />
        </Form.Item>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {t('schedules.recipientsHint')}
        </Typography.Text>
      </Form>
    </Modal>
  );
}

/**
 * Scheduled sends (OP-104, `reports.scheduled`, Premium): plans, then the history of the sends. A plan
 * is not created or modified on a suspended subscription (the API refuses it, the dialog explains).
 */
export function SchedulesPanel({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('analytics');
  const { has, can } = useCan();
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const stamp = useStamp();
  const [editing, setEditing] = useState<Schedule | null>(null);
  const [open, setOpen] = useState(false);
  const entitled = has('reports.scheduled');
  const manage = can('reports.schedule');
  const schedules = useQuery({
    queryKey: aKeys.schedules,
    queryFn: () => aget<Schedule[]>('/schedules'),
    enabled: entitled,
  });
  const deliveries = useQuery({
    queryKey: aKeys.deliveries,
    queryFn: () => aget<Delivery[]>(`/deliveries${qs({ limit: 30 })}`),
    enabled: entitled,
  });
  const toggle = useMutation({
    mutationFn: (s: Schedule) => apatch(`/schedules/${s.id}`, { isActive: !s.isActive }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: aKeys.schedules }),
    onError: (e) => void message.error(toMessage(e)),
  });
  const remove = useMutation({
    mutationFn: (s: Schedule) => adel(`/schedules/${s.id}`),
    onSuccess: () => {
      void message.success(t('schedules.removed'));
      void qc.invalidateQueries({ queryKey: aKeys.schedules });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  if (!entitled) return <Locked reason="plan" />;
  const when = (s: Schedule) =>
    s.frequency === 'WEEKLY'
      ? t('schedules.everyWeek', { day: t(`schedules.day.${s.weekday ?? 1}`), time: s.sendTime })
      : s.frequency === 'MONTHLY'
        ? t('schedules.everyMonth', { day: s.monthDay ?? 1, time: s.sendTime })
        : t('schedules.everyDay', { time: s.sendTime });
  return (
    <Flex vertical gap={16}>
      <Card
        size="small"
        title={t('schedules.title')}
        extra={
          manage && propertyId ? (
            <Button
              type="primary"
              icon={<PlusOutlined />}
              onClick={() => {
                setEditing(null);
                setOpen(true);
              }}
            >
              {t('schedules.new')}
            </Button>
          ) : null
        }
      >
        <State loading={schedules.isLoading} error={schedules.error} onRetry={() => void schedules.refetch()} rows={3}>
          <Table
            size="small"
            rowKey="id"
            pagination={false}
            tableLayout="fixed"
            scroll={{ x: 900 }}
            dataSource={schedules.data ?? []}
            locale={{ emptyText: t('schedules.empty') }}
            columns={[
              { title: t('schedules.name'), dataIndex: 'name', width: 190, ellipsis: true },
              { title: t('schedules.report'), width: 190, ellipsis: true, render: (_, s) => t(`report.${s.reportKey}`) },
              { title: t('schedules.when'), width: 150, ellipsis: true, render: (_, s) => when(s) },
              {
                title: t('schedules.formats'),
                width: 110,
                render: (_, s) => s.formats.map((f) => <Tag key={f}>{f.toUpperCase()}</Tag>),
              },
              { title: t('schedules.recipients'), align: 'right', width: 90, render: (_, s) => s.recipientUserIds.length },
              { title: t('schedules.next'), width: 160, render: (_, s) => stamp(s.nextRunAt, s.timezone) },
              {
                title: t('schedules.active'),
                width: 70,
                render: (_, s) => (
                  <Switch
                    checked={s.isActive}
                    disabled={!manage}
                    aria-label={`${t('schedules.active')} ${s.name}`}
                    onChange={() => toggle.mutate(s)}
                  />
                ),
              },
              {
                title: '',
                width: 90,
                render: (_, s) =>
                  manage ? (
                    <Flex gap={4}>
                      <Button
                        type="text"
                        icon={<EditOutlined />}
                        aria-label={`${t('schedules.edit')} ${s.name}`}
                        onClick={() => {
                          setEditing(s);
                          setOpen(true);
                        }}
                      />
                      <Popconfirm title={t('schedules.confirmDelete')} okText={t('schedules.delete')} cancelText={t('cancel')} onConfirm={() => remove.mutate(s)}>
                        <Button type="text" danger icon={<DeleteOutlined />} aria-label={`${t('schedules.delete')} ${s.name}`} />
                      </Popconfirm>
                    </Flex>
                  ) : null,
              },
            ]}
          />
        </State>
      </Card>
      <Card size="small" title={t('schedules.history')}>
        <State loading={deliveries.isLoading} error={deliveries.error} onRetry={() => void deliveries.refetch()} rows={3}>
          <Table
            size="small"
            rowKey="id"
            pagination={{ pageSize: 10, hideOnSinglePage: true, showSizeChanger: false }}
            tableLayout="fixed"
            scroll={{ x: 1000 }}
            dataSource={deliveries.data ?? []}
            locale={{ emptyText: t('schedules.noHistory') }}
            columns={[
              {
                title: t('schedules.sentAt'),
                width: 150,
                render: (_, d) =>
                  d.sentAt
                    ? new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(d.sentAt))
                    : '—',
              },
              { title: t('schedules.name'), dataIndex: 'scheduleName', width: 190, ellipsis: true },
              { title: t('schedules.report'), width: 190, ellipsis: true, render: (_, d) => t(`report.${d.reportKey}`) },
              { title: t('schedules.period'), width: 210, ellipsis: true, render: (_, d) => (d.periodFrom && d.periodTo ? rangeText(d.periodFrom, d.periodTo, i18n.language) : '—') },
              { title: t('schedules.formats'), width: 100, render: (_, d) => d.formats.map((f) => <Tag key={f}>{f.toUpperCase()}</Tag>) },
              { title: t('schedules.recipients'), ellipsis: true, render: (_, d) => d.recipients.map((r) => r.email).join(', ') },
              {
                title: t('schedules.status'),
                width: 110,
                render: (_, d) => (
                  <Tag color={d.status === 'SENT' ? 'green' : d.status === 'FAILED' ? 'red' : 'default'}>
                    {t(`schedules.statuses.${d.status}`)}
                  </Tag>
                ),
              },
            ]}
          />
        </State>
      </Card>
      {propertyId ? (
        <ScheduleForm open={open} onClose={() => setOpen(false)} propertyId={propertyId} editing={editing} />
      ) : null}
    </Flex>
  );
}
