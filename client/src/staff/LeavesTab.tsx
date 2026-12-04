import { CheckOutlined, CloseOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Card,
  Checkbox,
  Form,
  Input,
  Modal,
  Progress,
  Select,
  Space,
  Table,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ApiError } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { hKeys, hget, hpost, qs } from './api';
import type { Leave, LeaveBalanceLine, LeaveStatus, LeaveType } from './api';
import { QueryState, useMyEmployee, useStaffError } from './common';
import { DateInput } from '../components/DateInput';

const COLORS: Record<LeaveStatus, string> = {
  REQUESTED: 'gold',
  APPROVED: 'green',
  REJECTED: 'red',
  CANCELLED: 'default',
};

/** Leave requests (OP-45): request, approve / reject with the planning impact, balances. */
export function LeavesTab() {
  const { t, i18n } = useTranslation('staff');
  const { can } = useCan();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const manager = can('hr.leaves.manage');
  const me = useMyEmployee();
  const [status, setStatus] = useState<LeaveStatus | undefined>();
  const [creating, setCreating] = useState(false);
  const [decide, setDecide] = useState<{ leave: Leave; kind: 'approve' | 'reject' } | null>(null);
  const [impact, setImpact] = useState<number | null>(null);
  const [form] = Form.useForm<{
    type: string;
    fromDate: string;
    toDate: string;
    reason?: string;
  }>();
  const [decisionForm] = Form.useForm<{ note?: string; removeShifts?: boolean }>();

  const types = useQuery({
    queryKey: hKeys.leaveTypes,
    queryFn: async () => (await hget<{ items: LeaveType[] }>('/leave-types')).items,
  });
  const list = useQuery({
    queryKey: [...hKeys.leaves, status],
    queryFn: () => hget<{ items: Leave[] }>(`/leaves${qs({ status })}`),
  });
  const balances = useQuery({
    queryKey: [...hKeys.balances, me.data?.id],
    queryFn: () =>
      hget<{ year: number; items: LeaveBalanceLine[] }>(
        `/leave-balances${qs({ employeeId: me.data?.id })}`,
      ),
    enabled: !!me.data,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: hKeys.all });

  const create = useMutation({
    mutationFn: (v: { type: string; fromDate: string; toDate: string; reason?: string }) =>
      hpost<Leave>('/leaves', v),
    onSuccess: (l) => {
      void message.success(t('leaves.requested'));
      setImpact(l.planningImpact ?? 0);
      setCreating(false);
      refresh();
    },
    onError: (err) => void message.error(staffError(err)),
  });
  const decideM = useMutation({
    mutationFn: (v: {
      id: string;
      kind: 'approve' | 'reject';
      note?: string;
      removeShifts?: boolean;
    }) =>
      hpost(`/leaves/${v.id}/${v.kind}`, { note: v.note, removeShifts: v.removeShifts ?? false }),
    onSuccess: () => {
      setDecide(null);
      refresh();
    },
    onError: (err) => {
      if (err instanceof ApiError && err.reason === 'PLANNING_CONFLICT')
        void message.warning(t('leaves.planningConflict'));
      else void message.error(staffError(err));
    },
  });
  const cancel = useMutation({
    mutationFn: (id: string) => hpost(`/leaves/${id}/cancel`),
    onSuccess: refresh,
    onError: (err) => void message.error(staffError(err)),
  });

  const typeLabel = (code: string) => {
    const ty = types.data?.find((x) => x.code === code);
    return ty
      ? i18n.language.startsWith('en')
        ? (ty.name.en ?? ty.label ?? code)
        : (ty.label ?? ty.name.fr)
      : code;
  };

  return (
    <>
      {balances.data?.items.length ? (
        <Card
          size="small"
          title={t('leaves.balances', { year: balances.data.year })}
          style={{ marginBottom: 16 }}
        >
          <Space wrap size="large">
            {balances.data.items
              .filter((b) => b.allowance !== null || b.used > 0)
              .map((b) => (
                <div key={b.typeCode} style={{ minWidth: 180 }}>
                  <div>{typeLabel(b.typeCode)}</div>
                  {b.allowance !== null ? (
                    <Progress
                      percent={Math.min(
                        100,
                        Math.round(((b.used + b.pending) / Math.max(1, b.allowance)) * 100),
                      )}
                      success={{
                        percent: Math.min(
                          100,
                          Math.round((b.used / Math.max(1, b.allowance)) * 100),
                        ),
                      }}
                      format={() => t('leaves.remaining', { n: b.remaining })}
                      size="small"
                    />
                  ) : (
                    <Tag>{t('leaves.used', { n: b.used })}</Tag>
                  )}
                </div>
              ))}
          </Space>
        </Card>
      ) : null}
      <Space wrap style={{ marginBottom: 12 }}>
        <Select
          allowClear
          aria-label={t('leaves.status')}
          placeholder={t('leaves.status')}
          style={{ width: 180 }}
          value={status}
          onChange={setStatus}
          options={(['REQUESTED', 'APPROVED', 'REJECTED', 'CANCELLED'] as const).map((s) => ({
            value: s,
            label: t(`leaves.statuses.${s}`),
          }))}
        />
        <Button
          type="primary"
          icon={<PlusOutlined />}
          onClick={() => {
            form.resetFields();
            setCreating(true);
          }}
          disabled={!me.data}
        >
          {t('leaves.new')}
        </Button>
      </Space>
      {impact ? <p>{t('leaves.impact', { n: impact })}</p> : null}
      <QueryState
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        empty={!!list.data && !list.data.items.length}
        emptyText={t('leaves.empty')}
      >
        <Table<Leave>
          rowKey="id"
          size="small"
          scroll={{ x: 'max-content' }}
          dataSource={list.data?.items ?? []}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            { title: t('employees.name'), dataIndex: 'employeeName' },
            { title: t('leaves.type'), dataIndex: 'type', render: (v: string) => typeLabel(v) },
            { title: t('leaves.period'), render: (_: unknown, l) => `${l.fromDate} → ${l.toDate}` },
            { title: t('leaves.days'), dataIndex: 'days' },
            {
              title: t('leaves.status'),
              dataIndex: 'status',
              render: (s: LeaveStatus) => <Tag color={COLORS[s]}>{t(`leaves.statuses.${s}`)}</Tag>,
            },
            {
              title: t('leaves.reason'),
              dataIndex: 'reason',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: '',
              key: 'actions',
              render: (_: unknown, l) => (
                <Space wrap>
                  {manager && l.status === 'REQUESTED' ? (
                    <>
                      <Button
                        size="small"
                        type="primary"
                        icon={<CheckOutlined />}
                        onClick={() => {
                          decisionForm.resetFields();
                          setDecide({ leave: l, kind: 'approve' });
                        }}
                      >
                        {t('leaves.approve')}
                      </Button>
                      <Button
                        size="small"
                        danger
                        icon={<CloseOutlined />}
                        onClick={() => {
                          decisionForm.resetFields();
                          setDecide({ leave: l, kind: 'reject' });
                        }}
                      >
                        {t('leaves.reject')}
                      </Button>
                    </>
                  ) : null}
                  {(l.status === 'REQUESTED' || l.status === 'APPROVED') &&
                  (manager || l.employeeId === me.data?.id) ? (
                    <Button size="small" onClick={() => cancel.mutate(l.id)}>
                      {t('leaves.cancel')}
                    </Button>
                  ) : null}
                </Space>
              ),
            },
          ]}
        />
      </QueryState>
      <Modal
        open={creating}
        title={t('leaves.new')}
        okText={t('leaves.send')}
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
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item
            name="type"
            label={t('leaves.type')}
            rules={[{ required: true, message: t('required') }]}
          >
            <Select
              options={(types.data ?? [])
                .filter((x) => x.isActive)
                .map((x) => ({ value: x.code, label: typeLabel(x.code) }))}
            />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item
              name="fromDate"
              label={t('leaves.from')}
              rules={[{ required: true, message: t('required') }]}
            >
              <DateInput />
            </Form.Item>
            <Form.Item
              name="toDate"
              label={t('leaves.to')}
              dependencies={['fromDate']}
              rules={[
                { required: true, message: t('required') },
                ({ getFieldValue }) => ({
                  validator: (_r, v: string) =>
                    !v || !getFieldValue('fromDate') || v >= getFieldValue('fromDate')
                      ? Promise.resolve()
                      : Promise.reject(new Error(t('leaves.endBeforeStart'))),
                }),
              ]}
            >
              <DateInput />
            </Form.Item>
          </Space>
          <Form.Item name="reason" label={t('leaves.reason')}>
            <Input.TextArea rows={2} maxLength={300} />
          </Form.Item>
        </Form>
      </Modal>
      <Modal
        open={!!decide}
        title={
          decide
            ? t(decide.kind === 'approve' ? 'leaves.approveTitle' : 'leaves.rejectTitle', {
                name: decide.leave.employeeName,
              })
            : ''
        }
        okText={decide ? t(decide.kind === 'approve' ? 'leaves.approve' : 'leaves.reject') : ''}
        okButtonProps={{ danger: decide?.kind === 'reject' }}
        cancelText={t('cancel')}
        confirmLoading={decideM.isPending}
        onCancel={() => setDecide(null)}
        onOk={() =>
          void decisionForm.validateFields().then(
            (v) => {
              if (decide)
                decideM.mutate({
                  id: decide.leave.id,
                  kind: decide.kind,
                  ...(v.note ? { note: v.note } : {}),
                  removeShifts: !!v.removeShifts,
                });
            },
            () => undefined,
          )
        }
        destroyOnHidden
      >
        <Form form={decisionForm} layout="vertical" preserve={false}>
          <Form.Item name="note" label={t('leaves.note')}>
            <Input.TextArea rows={2} maxLength={300} />
          </Form.Item>
          {decide?.kind === 'approve' ? (
            <Form.Item
              name="removeShifts"
              valuePropName="checked"
              extra={t('leaves.removeShiftsHelp')}
            >
              <Checkbox>{t('leaves.removeShifts')}</Checkbox>
            </Form.Item>
          ) : null}
        </Form>
      </Modal>
    </>
  );
}
