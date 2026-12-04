import { CopyOutlined, LeftOutlined, RightOutlined, SendOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Button, Form, Input, Modal, Popconfirm, Select, Space, Tag, message } from 'antd';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError, ResourceTimeline, useUiStore } from '@hm/ui';
import type { MoveEvent, SelectEvent, TimelineBlock, TimelineSegment } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { hKeys, hdel, hget, hpatch, hpost, minutesLabel, qs } from './api';
import type { Schedule, ScheduleWarning, Shift } from './api';
import { QueryState, addDays, mondayOf, today, useDepartments, useStaffError } from './common';
import { DateInput } from '../components/DateInput';

interface ConflictLine {
  kind: string;
  date: string;
  minutes?: number;
  limit?: number;
}

/** Local shift editor: a template or explicit times; the REST conflict can be acknowledged. */
interface Draft {
  id?: string;
  employeeId: string;
  employeeName: string;
  date: string;
  templateId?: string | undefined;
  startTime?: string | undefined;
  endTime?: string | undefined;
}

/**
 * Weekly planning of a department (OP-41) on the `ResourceTimeline`: one row per employee, one
 * cell per day. Dragging a shift moves it (employee and/or day); the server checks double shifts,
 * approved leaves and the minimal rest, and a refused move is rolled back with the reason.
 * Drafts are published with a notification to the staff concerned.
 */
export function PlanningTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('staff');
  const { can } = useCan();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const locale = useUiStore((s) => s.language);
  const manage = can('hr.schedules.manage');
  const departments = useDepartments(propertyId);
  const [deptId, setDeptId] = useState<string | undefined>();
  const [week, setWeek] = useState(mondayOf(today()));
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conflicts, setConflicts] = useState<ConflictLine[]>([]);
  const [form] = Form.useForm<{ templateId?: string; startTime?: string; endTime?: string }>();
  const department = deptId ?? departments.data?.[0]?.id;

  const q = useQuery({
    queryKey: [...hKeys.schedule, department, week],
    queryFn: () =>
      hget<Schedule>(`/schedule${qs({ departmentId: department, from: week, days: 7 })}`),
    enabled: !!department,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: hKeys.all });

  const explain = (err: unknown) => {
    if (err instanceof ApiError && Array.isArray(err.meta?.['conflicts']))
      setConflicts(err.meta['conflicts'] as ConflictLine[]);
    return staffError(err);
  };

  const move = useMutation({
    mutationFn: (v: { id: string; employeeId: string; date: string; acknowledgeRest?: boolean }) =>
      hpatch<{ shift: Shift; warnings: ScheduleWarning[] }>(`/schedule/shifts/${v.id}`, {
        employeeId: v.employeeId,
        date: v.date,
        acknowledgeRest: v.acknowledgeRest ?? false,
      }),
    onSuccess: () => {
      setConflicts([]);
      void message.success(t('planning.moved'));
    },
    onError: (err) => void message.error(explain(err)),
    onSettled: refresh,
  });
  const save = useMutation({
    mutationFn: (v: { draft: Draft; body: Record<string, unknown> }) =>
      v.draft.id
        ? hpatch(`/schedule/shifts/${v.draft.id}`, v.body)
        : hpost('/schedule/shifts', {
            employeeId: v.draft.employeeId,
            date: v.draft.date,
            ...v.body,
          }),
    onSuccess: () => {
      setDraft(null);
      setConflicts([]);
      void message.success(t('planning.saved'));
      refresh();
    },
    onError: (err) => void message.error(explain(err)),
  });
  const remove = useMutation({
    mutationFn: (id: string) => hdel(`/schedule/shifts/${id}`),
    onSuccess: () => {
      setDraft(null);
      refresh();
    },
    onError: (err) => void message.error(staffError(err)),
  });
  const copy = useMutation({
    mutationFn: () =>
      hpost<{ created: number; skipped: number }>('/schedule/copy-week', {
        departmentId: department,
        fromWeek: addDays(week, -7),
        toWeek: week,
      }),
    onSuccess: (r) => {
      void message.success(t('planning.copied', { n: r.created, skipped: r.skipped }));
      refresh();
    },
    onError: (err) => void message.error(staffError(err)),
  });
  const publish = useMutation({
    mutationFn: () =>
      hpost<{ published: number; notified: number }>('/schedule/publish', {
        departmentId: department,
        from: week,
        days: 7,
      }),
    onSuccess: (r) => {
      void message.success(t('planning.publishedN', { n: r.published, notified: r.notified }));
      refresh();
    },
    onError: (err) => void message.error(staffError(err)),
  });

  const model = useMemo(() => {
    const s = q.data;
    if (!s) return null;
    const segments: TimelineSegment[] = s.shifts.map((sh) => ({
      id: sh.id,
      resourceId: sh.employeeId,
      start: sh.date,
      end: addDays(sh.date, 1),
      label: `${sh.localStart.slice(11, 16)}–${sh.localEnd.slice(11, 16)}${sh.templateName ? ` ${sh.templateName}` : ''}`,
      ariaLabel: t('planning.shiftAria', {
        from: sh.localStart.slice(11, 16),
        to: sh.localEnd.slice(11, 16),
        status: t(`planning.status.${sh.status}`),
      }),
      colorKey: sh.status,
      draggable: manage,
      resizable: false,
      tooltip: `${sh.localStart.slice(11, 16)}–${sh.localEnd.slice(11, 16)} · ${minutesLabel(sh.plannedMinutes)} · ${t(`planning.status.${sh.status}`)}`,
      data: sh,
    }));
    const blocks: TimelineBlock[] = s.leaves.map((l) => ({
      id: l.id,
      resourceId: l.employeeId,
      start: l.from < s.from ? s.from : l.from,
      end: addDays(l.to > addDays(s.to, -1) ? addDays(s.to, -1) : l.to, 1),
      label: `${t('planning.leave')} · ${l.type}${l.status === 'REQUESTED' ? ` (${t('planning.pending')})` : ''}`,
    }));
    return {
      resources: s.employees.map((e) => ({
        id: e.id,
        label: e.name,
        sublabel: `${minutesLabel(e.plannedMinutes)}${e.overLimit ? ' ⚠' : ''}`,
        ariaLabel: `${e.name}, ${minutesLabel(e.plannedMinutes)}`,
      })),
      segments,
      blocks,
      templates: s.templates.filter((tpl) => tpl.isActive),
      overLimit: s.employees.filter((e) => e.overLimit).map((e) => e.name),
      s,
    };
  }, [q.data, manage, t]);

  const openCell = (e: SelectEvent) => {
    const emp = q.data?.employees.find((x) => x.id === e.resourceId);
    form.resetFields();
    setConflicts([]);
    setDraft({
      employeeId: e.resourceId,
      employeeName: emp?.name ?? '',
      date: e.start.slice(0, 10),
    });
  };
  const openShift = (sh: Shift) => {
    const emp = q.data?.employees.find((x) => x.id === sh.employeeId);
    form.resetFields();
    form.setFieldsValue({
      templateId: sh.shiftTemplateId ?? undefined,
      startTime: sh.localStart.slice(11, 16),
      endTime: sh.localEnd.slice(11, 16),
    });
    setConflicts([]);
    setDraft({
      id: sh.id,
      employeeId: sh.employeeId,
      employeeName: emp?.name ?? '',
      date: sh.date,
    });
  };
  const onMove = (e: MoveEvent) => {
    const sh = e.segment.data as Shift;
    move.mutate({ id: sh.id, employeeId: e.resourceId, date: e.start.slice(0, 10) });
  };
  const submit = (acknowledgeRest: boolean) =>
    void form.validateFields().then(
      (v) => {
        if (!draft) return;
        const body: Record<string, unknown> = v.templateId
          ? { shiftTemplateId: v.templateId }
          : { startTime: v.startTime, endTime: v.endTime };
        save.mutate({ draft, body: { ...body, acknowledgeRest } });
      },
      () => undefined,
    );
  const hasRest =
    conflicts.some((c) => c.kind === 'REST') && conflicts.every((c) => c.kind === 'REST');

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          aria-label={t('department')}
          style={{ width: 220 }}
          value={department}
          onChange={setDeptId}
          options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
        />
        <Button
          aria-label={t('planning.prevWeek')}
          icon={<LeftOutlined />}
          onClick={() => setWeek(addDays(week, -7))}
        />
        <DateInput
          aria-label={t('planning.week')}
          value={week}
          onChange={(v: string) => v && setWeek(mondayOf(v))}
          style={{ width: 160 }}
        />
        <Button
          aria-label={t('planning.nextWeek')}
          icon={<RightOutlined />}
          onClick={() => setWeek(addDays(week, 7))}
        />
        <Button onClick={() => setWeek(mondayOf(today()))}>{t('planning.thisWeek')}</Button>
        {manage ? (
          <>
            <Popconfirm
              title={t('planning.copyConfirm')}
              okText={t('confirm')}
              cancelText={t('cancel')}
              onConfirm={() => copy.mutate()}
            >
              <Button icon={<CopyOutlined />} loading={copy.isPending} disabled={!department}>
                {t('planning.copyWeek')}
              </Button>
            </Popconfirm>
            <Button
              type="primary"
              icon={<SendOutlined />}
              loading={publish.isPending}
              disabled={!q.data?.counts.draft}
              onClick={() => publish.mutate()}
            >
              {t('planning.publish')}
              {q.data?.counts.draft ? ` (${q.data.counts.draft})` : ''}
            </Button>
          </>
        ) : null}
        {q.data ? <Tag>{q.data.timezone}</Tag> : null}
      </Space>
      {model?.overLimit.length ? (
        <Alert
          style={{ marginBottom: 12 }}
          type="warning"
          showIcon
          message={t('planning.overLimit', {
            names: model.overLimit.join(', '),
            hours: model.s.maxWeeklyHours,
          })}
        />
      ) : null}
      <QueryState
        loading={departments.isLoading || q.isLoading}
        error={q.error}
        onRetry={() => void q.refetch()}
        empty={!department || (!!model && !model.resources.length)}
        emptyText={t('planning.empty')}
      >
        {model ? (
          <div style={{ overflowX: 'auto' }}>
            <ResourceTimeline
              ariaLabel={t('planning.aria')}
              resources={model.resources}
              segments={model.segments}
              blocks={model.blocks}
              from={week}
              to={addDays(week, 7)}
              cellWidth={96}
              snap={1}
              height={Math.max(220, model.resources.length * 48 + 100)}
              locale={locale}
              colors={{
                DRAFT: { bg: '#fff1b8', fg: '#613400' },
                PUBLISHED: { bg: '#b7eb8f', fg: '#135200' },
              }}
              cornerLabel={t('planning.employees')}
              onMove={manage ? onMove : undefined}
              onSegmentClick={(s) => (manage ? openShift(s.data as Shift) : undefined)}
              onSelectRange={manage ? openCell : undefined}
              labels={{
                hint: t('planning.hint'),
                grabbed: (s) => t('planning.grabbed', { s }),
                moved: (r, a, b) => t('planning.movedAria', { r, a, b }),
                dropped: (s) => t('planning.dropped', { s }),
                cancelled: t('planning.cancelled'),
              }}
            />
          </div>
        ) : null}
      </QueryState>
      <Modal
        open={!!draft}
        title={draft?.id ? t('planning.editShift') : t('planning.newShift')}
        onCancel={() => setDraft(null)}
        destroyOnHidden
        footer={[
          draft?.id ? (
            <Popconfirm
              key="del"
              title={t('planning.deleteConfirm')}
              okText={t('confirm')}
              cancelText={t('cancel')}
              onConfirm={() => remove.mutate(draft.id!)}
            >
              <Button danger>{t('delete')}</Button>
            </Popconfirm>
          ) : null,
          <Button key="cancel" onClick={() => setDraft(null)}>
            {t('cancel')}
          </Button>,
          hasRest ? (
            <Button key="ack" loading={save.isPending} onClick={() => submit(true)}>
              {t('planning.acknowledgeRest')}
            </Button>
          ) : null,
          <Button key="ok" type="primary" loading={save.isPending} onClick={() => submit(false)}>
            {t('save')}
          </Button>,
        ]}
      >
        {draft ? (
          <p>
            <strong>{draft.employeeName}</strong> · {draft.date}
          </p>
        ) : null}
        {conflicts.length ? (
          <Alert
            style={{ marginBottom: 12 }}
            type="error"
            showIcon
            message={t('reason.SCHEDULE_CONFLICT')}
            description={
              <ul style={{ margin: 0, paddingInlineStart: 18 }}>
                {conflicts.map((c, i) => (
                  <li key={i}>
                    {t(`planning.conflict.${c.kind}`, {
                      defaultValue: c.kind,
                      minutes: c.minutes,
                      limit: c.limit,
                    })}
                  </li>
                ))}
              </ul>
            }
          />
        ) : null}
        <Form form={form} layout="vertical">
          <Form.Item name="templateId" label={t('planning.template')}>
            <Select
              allowClear
              options={(model?.templates ?? []).map((tpl) => ({
                value: tpl.id,
                label: `${tpl.name} (${tpl.startTime}–${tpl.endTime})`,
              }))}
            />
          </Form.Item>
          <Form.Item noStyle shouldUpdate={(a, b) => a.templateId !== b.templateId}>
            {({ getFieldValue }) =>
              getFieldValue('templateId') ? null : (
                <Space align="start" wrap>
                  <Form.Item
                    name="startTime"
                    label={t('planning.start')}
                    rules={[{ required: true, message: t('required') }]}
                  >
                    <Input type="time" />
                  </Form.Item>
                  <Form.Item
                    name="endTime"
                    label={t('planning.end')}
                    rules={[{ required: true, message: t('required') }]}
                  >
                    <Input type="time" />
                  </Form.Item>
                </Space>
              )
            }
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
