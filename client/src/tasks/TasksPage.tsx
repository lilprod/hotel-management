import { CheckOutlined, PlayCircleOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Checkbox,
  Drawer,
  Form,
  Input,
  List,
  Modal,
  Segmented,
  Select,
  Space,
  Table,
  Tag,
  Typography,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useMeStore } from '../auth/session';
import { useApiError } from '../auth/useApiError';
import { useCan } from '../auth/useCan';
import { useRealtimeEvents } from '../reservations/realtime';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { QueryState, useDepartments } from '../staff/common';
import {
  TASK_EVENT_TYPES,
  TASK_PRIORITIES,
  TASK_STATUSES,
  tKeys,
  tget,
  tpatch,
  tpost,
  qs,
} from './api';
import type { Task, TaskPriority, TaskStatus } from './api';

const PRIORITY_COLORS: Record<TaskPriority, string> = {
  URGENT: 'red',
  HIGH: 'orange',
  NORMAL: 'blue',
  LOW: 'default',
};
const STATUS_COLORS: Record<TaskStatus, string> = {
  TODO: 'default',
  IN_PROGRESS: 'processing',
  DONE: 'success',
  CANCELLED: 'default',
};

type Scope = 'mine' | 'department' | 'all';

/**
 * Tasks (OP-43): « Mes tâches » for the executor (`tasks.update_own`), department queue with
 * « take it », and the full list with creation / assignment for the managers. Live updates.
 */
export function TasksPage() {
  const { t } = useTranslation('tasks');
  const { can } = useCan();
  const qc = useQueryClient();
  const toMessage = useApiError();
  const { propertyId } = useActiveProperty();
  const meId = useMeStore((s) => s.me?.user.id);
  const manager = can('tasks.update') || can('tasks.assign') || can('tasks.create');
  const [scope, setScope] = useState<Scope>('mine');
  const [status, setStatus] = useState<TaskStatus | undefined>();
  const [openOnly, setOpenOnly] = useState(true);
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<string | null>(null);
  const [form] = Form.useForm<{
    title: string;
    description?: string;
    departmentId?: string;
    priority: TaskPriority;
    dueAt?: string;
    toMe?: boolean;
  }>();
  const [commentForm] = Form.useForm<{ body: string }>();
  const departments = useDepartments(propertyId);

  useRealtimeEvents(TASK_EVENT_TYPES, () => void qc.invalidateQueries({ queryKey: tKeys.all }));

  const list = useQuery({
    queryKey: [...tKeys.list, scope, status, openOnly, propertyId],
    queryFn: () =>
      tget<{ items: Task[] }>(
        `/${qs({ scope, propertyId, status, open: openOnly && !status ? 'true' : undefined })}`,
      ),
  });
  const one = useQuery({
    queryKey: [...tKeys.one, detail],
    queryFn: () => tget<Task>(`/${detail}`),
    enabled: !!detail,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: tKeys.all });
  const fail = (err: unknown) => void message.error(toMessage(err));

  const create = useMutation({
    mutationFn: (v: {
      title: string;
      description?: string;
      departmentId?: string;
      priority: TaskPriority;
      dueAt?: string;
      toMe?: boolean;
    }) =>
      tpost<Task>('', {
        propertyId,
        title: v.title,
        description: v.description,
        departmentId: v.departmentId,
        priority: v.priority,
        dueAt: v.dueAt ? new Date(v.dueAt).toISOString() : undefined,
        ...(v.toMe && meId ? { assignedToId: meId } : {}),
      }),
    onSuccess: () => {
      setCreating(false);
      void message.success(t('created'));
      refresh();
    },
    onError: fail,
  });
  const setStatusM = useMutation({
    mutationFn: (v: { id: string; status: TaskStatus }) =>
      tpost<Task>(`/${v.id}/status`, { status: v.status }),
    onSuccess: refresh,
    onError: fail,
  });
  const claim = useMutation({
    mutationFn: (id: string) => tpost<Task>(`/${id}/claim`),
    onSuccess: () => {
      void message.success(t('claimed'));
      refresh();
    },
    onError: fail,
  });
  const comment = useMutation({
    mutationFn: (v: { id: string; body: string }) => tpost(`/${v.id}/comments`, { body: v.body }),
    onSuccess: () => {
      commentForm.resetFields();
      refresh();
    },
    onError: fail,
  });
  const reassign = useMutation({
    mutationFn: (v: { id: string; departmentId: string | null }) =>
      tpatch(`/${v.id}`, { departmentId: v.departmentId }),
    onSuccess: refresh,
    onError: fail,
  });

  const actions = (task: Task) => (
    <Space wrap>
      {task.assignedToId === null &&
      task.departmentId &&
      task.status !== 'DONE' &&
      task.status !== 'CANCELLED' ? (
        <Button size="small" onClick={() => claim.mutate(task.id)}>
          {t('claim')}
        </Button>
      ) : null}
      {task.status === 'TODO' && task.assignedToId ? (
        <Button
          size="small"
          icon={<PlayCircleOutlined />}
          onClick={() => setStatusM.mutate({ id: task.id, status: 'IN_PROGRESS' })}
        >
          {t('start')}
        </Button>
      ) : null}
      {task.status === 'IN_PROGRESS' || task.status === 'TODO' ? (
        <Button
          size="small"
          type="primary"
          icon={<CheckOutlined />}
          onClick={() => setStatusM.mutate({ id: task.id, status: 'DONE' })}
        >
          {t('done')}
        </Button>
      ) : null}
    </Space>
  );

  const items = list.data?.items ?? [];
  return (
    <>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        actions={
          <Space wrap>
            <PropertySelect />
            {can('tasks.create') ? (
              <Button
                type="primary"
                icon={<PlusOutlined />}
                onClick={() => {
                  form.resetFields();
                  form.setFieldsValue({ priority: 'NORMAL' });
                  setCreating(true);
                }}
              >
                {t('new')}
              </Button>
            ) : null}
          </Space>
        }
      />
      <Space wrap style={{ marginBottom: 12 }}>
        <Segmented
          aria-label={t('scope')}
          value={scope}
          onChange={(v) => setScope(v as Scope)}
          options={[
            { value: 'mine', label: t('scopes.mine') },
            { value: 'department', label: t('scopes.department') },
            ...(manager ? [{ value: 'all', label: t('scopes.all') }] : []),
          ]}
        />
        <Select
          allowClear
          aria-label={t('status')}
          placeholder={t('status')}
          style={{ width: 170 }}
          value={status}
          onChange={setStatus}
          options={TASK_STATUSES.map((s) => ({ value: s, label: t(`statuses.${s}`) }))}
        />
        <Segmented
          aria-label={t('openOnly')}
          value={openOnly ? 'open' : 'all'}
          onChange={(v) => setOpenOnly(v === 'open')}
          options={[
            { value: 'open', label: t('open') },
            { value: 'all', label: t('everything') },
          ]}
        />
      </Space>
      <QueryState
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        empty={!items.length}
        emptyText={t(scope === 'mine' ? 'emptyMine' : 'empty')}
      >
        <Table<Task>
          rowKey="id"
          size="small"
          scroll={{ x: 'max-content' }}
          dataSource={items}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            {
              title: t('task'),
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  <Button
                    type="link"
                    style={{ padding: 0, height: 'auto' }}
                    onClick={() => setDetail(r.id)}
                  >
                    {r.title}
                  </Button>
                  {r.department ? (
                    <Typography.Text type="secondary">{departments.data?.find((d) => d.id === r.department?.id)?.name ?? r.department.name}</Typography.Text>
                  ) : null}
                </Space>
              ),
            },
            {
              title: t('priority'),
              dataIndex: 'priority',
              render: (p: TaskPriority) => (
                <Tag color={PRIORITY_COLORS[p]}>{t(`priorities.${p}`)}</Tag>
              ),
            },
            {
              title: t('status'),
              dataIndex: 'status',
              render: (s: TaskStatus) => <Tag color={STATUS_COLORS[s]}>{t(`statuses.${s}`)}</Tag>,
            },
            {
              title: t('assignee'),
              render: (_: unknown, r) => r.assignedToName ?? (r.department ? t('unassigned') : '—'),
            },
            {
              title: t('due'),
              dataIndex: 'dueAt',
              render: (v: string | null, r) =>
                v ? (
                  <Tag color={r.overdue ? 'red' : undefined}>{new Date(v).toLocaleString()}</Tag>
                ) : (
                  '—'
                ),
            },
            {
              title: '',
              key: 'a',
              render: (_: unknown, r) => actions(r),
            },
          ]}
        />
      </QueryState>
      <Modal
        open={creating}
        title={t('new')}
        okText={t('create')}
        cancelText={t('cancel')}
        confirmLoading={create.isPending}
        onCancel={() => setCreating(false)}
        onOk={() =>
          void form.validateFields().then(
            (v) => create.mutate(v),
            () => undefined,
          )
        }
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Form.Item
            name="title"
            label={t('titleLabel')}
            rules={[{ required: true, min: 2, message: t('required') }]}
          >
            <Input maxLength={160} />
          </Form.Item>
          <Form.Item name="description" label={t('description')}>
            <Input.TextArea rows={3} maxLength={4000} />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item name="priority" label={t('priority')}>
              <Select
                style={{ width: 160 }}
                options={TASK_PRIORITIES.map((p) => ({ value: p, label: t(`priorities.${p}`) }))}
              />
            </Form.Item>
            <Form.Item name="dueAt" label={t('due')}>
              <Input type="datetime-local" />
            </Form.Item>
          </Space>
          <Form.Item name="toMe" valuePropName="checked">
            <Checkbox>{t('assignToMe')}</Checkbox>
          </Form.Item>
          {can('tasks.assign') ? (
            <Form.Item name="departmentId" label={t('department')} extra={t('departmentHelp')}>
              <Select
                allowClear
                options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
              />
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
      <Drawer
        open={!!detail}
        onClose={() => setDetail(null)}
        width={460}
        title={one.data?.title ?? t('task')}
        destroyOnHidden
      >
        <QueryState
          loading={one.isLoading}
          error={one.error}
          onRetry={() => void one.refetch()}
          empty={false}
          emptyText=""
        >
          {one.data ? (
            <Space direction="vertical" style={{ width: '100%' }} size="middle">
              <Space wrap>
                <Tag color={PRIORITY_COLORS[one.data.priority]}>
                  {t(`priorities.${one.data.priority}`)}
                </Tag>
                <Tag color={STATUS_COLORS[one.data.status]}>{t(`statuses.${one.data.status}`)}</Tag>
                {one.data.overdue ? <Tag color="red">{t('overdue')}</Tag> : null}
              </Space>
              {one.data.description ? (
                <Typography.Paragraph>{one.data.description}</Typography.Paragraph>
              ) : null}
              <Typography.Text type="secondary">
                {t('assignee')}: {one.data.assignedToName ?? t('unassigned')} ·{' '}
                {t('createdBy', { name: one.data.createdByName ?? '—' })}
              </Typography.Text>
              {actions(one.data)}
              {can('tasks.assign') && one.data.assignedToId === null ? (
                <Select
                  allowClear
                  placeholder={t('department')}
                  style={{ width: '100%' }}
                  value={one.data.departmentId ?? undefined}
                  onChange={(v) => reassign.mutate({ id: one.data!.id, departmentId: v ?? null })}
                  options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
                />
              ) : null}
              <List
                header={t('comments')}
                locale={{ emptyText: t('noComments') }}
                dataSource={one.data.comments}
                renderItem={(c) => (
                  <List.Item>
                    <List.Item.Meta
                      title={`${c.authorName ?? '—'} · ${new Date(c.createdAt).toLocaleString()}`}
                      description={c.body}
                    />
                  </List.Item>
                )}
              />
              <Form
                form={commentForm}
                layout="vertical"
                onFinish={(v) => comment.mutate({ id: one.data!.id, body: v.body })}
              >
                <Form.Item
                  name="body"
                  label={t('addComment')}
                  rules={[{ required: true, whitespace: true, message: t('required') }]}
                >
                  <Input.TextArea rows={2} maxLength={2000} />
                </Form.Item>
                <Button htmlType="submit" loading={comment.isPending}>
                  {t('send')}
                </Button>
              </Form>
            </Space>
          ) : null}
        </QueryState>
      </Drawer>
    </>
  );
}
