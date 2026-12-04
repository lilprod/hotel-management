import { DownloadOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Button, Form, Input, Modal, Select, Space, Statistic, Table, Tag, message } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { useCan } from '../auth/useCan';
import { hKeys, hget, hpatch, minutesLabel, qs } from './api';
import type { Timesheet, TimesheetRow, TimeEntry } from './api';
import { QueryState, addDays, today, useDepartments, useStaffError } from './common';
import { EntryTags } from './TimeclockTab';
import { apiClient } from '../auth/session';

const monthStart = () => `${today().slice(0, 8)}01`;

/** Timesheets of a period (OP-42): planned / worked / late / overtime, corrections, CSV export. */
export function TimesheetsTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('staff');
  const { can } = useCan();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const [from, setFrom] = useState(monthStart());
  const [to, setTo] = useState(today());
  const [dept, setDept] = useState<string | undefined>();
  const [fix, setFix] = useState<TimeEntry | null>(null);
  const [form] = Form.useForm<{ clockIn: string; clockOut?: string; reason: string }>();
  const departments = useDepartments(propertyId);
  const canEdit = can('hr.timeclock.edit');

  const q = useQuery({
    queryKey: [...hKeys.timesheet, from, to, dept],
    queryFn: () => hget<Timesheet>(`/timeclock/timesheet${qs({ from, to, departmentId: dept })}`),
  });
  const correct = useMutation({
    mutationFn: (v: { id: string; clockInAt: string; clockOutAt: string | null; reason: string }) =>
      hpatch(`/timeclock/entries/${v.id}`, {
        clockInAt: v.clockInAt,
        clockOutAt: v.clockOutAt,
        reason: v.reason,
      }),
    onSuccess: () => {
      void message.success(t('timesheets.corrected'));
      setFix(null);
      void qc.invalidateQueries({ queryKey: hKeys.all });
    },
    onError: (err) => void message.error(staffError(err)),
  });

  const download = async () => {
    try {
      const res = await fetch(
        `/api/v1/t/hr/timeclock/timesheet.csv${qs({ from, to, departmentId: dept })}`,
        {
          headers: { Authorization: `Bearer ${apiClient.getAccessToken() ?? ''}` },
          credentials: 'include',
        },
      );
      if (!res.ok) throw new Error(String(res.status));
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement('a');
      a.href = url;
      a.download = `timesheet-${from}-${to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      void message.error(t('timesheets.exportFailed'));
    }
  };

  const openFix = (e: TimeEntry) => {
    form.setFieldsValue({ clockIn: e.localIn, clockOut: e.localOut ?? undefined, reason: '' });
    setFix(e);
  };
  /** Instant of a local stamp, using the offset of the entry itself (local stamp vs real instant). */
  const instantFor = (e: TimeEntry, stamp: string) => {
    const offset = Date.parse(`${e.localIn}:00Z`) - Date.parse(e.clockInAt);
    return new Date(Date.parse(`${stamp}:00Z`) - offset).toISOString();
  };

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input
          type="date"
          aria-label={t('timesheets.from')}
          value={from}
          onChange={(e) => e.target.value && setFrom(e.target.value)}
          style={{ width: 160 }}
        />
        <Input
          type="date"
          aria-label={t('timesheets.to')}
          value={to}
          max={addDays(today(), 366)}
          onChange={(e) => e.target.value && setTo(e.target.value)}
          style={{ width: 160 }}
        />
        <Select
          allowClear
          aria-label={t('department')}
          placeholder={t('department')}
          style={{ width: 200 }}
          value={dept}
          onChange={setDept}
          options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
        />
        <Button icon={<DownloadOutlined />} onClick={() => void download()}>
          {t('timesheets.export')}
        </Button>
      </Space>
      <QueryState
        loading={q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={!!q.data && !q.data.rows.length}
        emptyText={t('timesheets.empty')}
      >
        {q.data ? (
          <>
            <Space wrap size="large" style={{ marginBottom: 12 }}>
              <Statistic
                title={t('timesheets.planned')}
                value={minutesLabel(q.data.totals.plannedMinutes)}
              />
              <Statistic
                title={t('timesheets.worked')}
                value={minutesLabel(q.data.totals.workedMinutes)}
              />
              <Statistic
                title={t('timesheets.late')}
                value={minutesLabel(q.data.totals.lateMinutes)}
              />
              <Statistic
                title={t('timesheets.overtime')}
                value={minutesLabel(q.data.totals.overtimeMinutes)}
              />
            </Space>
            <Table<TimesheetRow>
              rowKey="employeeId"
              size="small"
              scroll={{ x: 'max-content' }}
              dataSource={q.data.rows}
              pagination={{ pageSize: 25, hideOnSinglePage: true }}
              columns={[
                {
                  title: t('employees.name'),
                  render: (_: unknown, r) => `${r.name}${r.matricule ? ` (${r.matricule})` : ''}`,
                },
                {
                  title: t('department'),
                  dataIndex: 'department',
                  render: (v: string | null) => v ?? '—',
                },
                {
                  title: t('timesheets.planned'),
                  dataIndex: 'plannedMinutes',
                  render: (v: number) => minutesLabel(v),
                },
                {
                  title: t('timesheets.worked'),
                  dataIndex: 'workedMinutes',
                  render: (v: number) => minutesLabel(v),
                },
                {
                  title: t('timesheets.late'),
                  render: (_: unknown, r) =>
                    r.lateCount ? (
                      <Tag color="orange">
                        {r.lateCount} · {minutesLabel(r.lateMinutes)}
                      </Tag>
                    ) : (
                      '—'
                    ),
                },
                {
                  title: t('timesheets.overtime'),
                  dataIndex: 'overtimeMinutes',
                  render: (v: number) => (v ? <Tag color="blue">{minutesLabel(v)}</Tag> : '—'),
                },
                {
                  title: t('timesheets.anomalies'),
                  dataIndex: 'anomalies',
                  render: (v: number) => v || '—',
                },
              ]}
              expandable={{
                expandedRowRender: (r) => (
                  <Table<TimeEntry>
                    rowKey="id"
                    size="small"
                    pagination={false}
                    dataSource={r.entries}
                    columns={[
                      { title: t('timesheets.date'), dataIndex: 'workDate' },
                      {
                        title: t('clock.hours'),
                        render: (_: unknown, e) =>
                          `${e.localIn.slice(11, 16)} → ${e.localOut ? e.localOut.slice(11, 16) : '…'}`,
                      },
                      {
                        title: t('timesheets.planned'),
                        render: (_: unknown, e) =>
                          e.plannedStart
                            ? `${e.plannedStart.slice(11, 16)}–${(e.plannedEnd ?? '').slice(11, 16)}`
                            : '—',
                      },
                      {
                        title: t('timesheets.worked'),
                        dataIndex: 'workedMinutes',
                        render: (v: number | null) => minutesLabel(v),
                      },
                      { title: '', render: (_: unknown, e) => <EntryTags e={e} /> },
                      ...(canEdit
                        ? [
                            {
                              title: '',
                              render: (_: unknown, e: TimeEntry) => (
                                <Button size="small" onClick={() => openFix(e)}>
                                  {t('timesheets.correct')}
                                </Button>
                              ),
                            },
                          ]
                        : []),
                    ]}
                  />
                ),
              }}
            />
          </>
        ) : null}
      </QueryState>
      <Modal
        open={!!fix}
        title={t('timesheets.correctTitle')}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={correct.isPending}
        onCancel={() => setFix(null)}
        destroyOnHidden
        onOk={() =>
          void form.validateFields().then(
            (v) => {
              if (!fix) return;
              correct.mutate({
                id: fix.id,
                clockInAt: instantFor(fix, v.clockIn),
                clockOutAt: v.clockOut ? instantFor(fix, v.clockOut) : null,
                reason: v.reason,
              });
            },
            () => undefined,
          )
        }
      >
        <p>{t('timesheets.correctHelp')}</p>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="clockIn"
            label={t('timesheets.clockIn')}
            rules={[{ required: true, message: t('required') }]}
          >
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item name="clockOut" label={t('timesheets.clockOut')}>
            <Input type="datetime-local" />
          </Form.Item>
          <Form.Item
            name="reason"
            label={t('timesheets.reason')}
            rules={[{ required: true, min: 5, message: t('timesheets.reasonRequired') }]}
          >
            <Input.TextArea rows={2} maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
