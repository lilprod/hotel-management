import { KeyOutlined, PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Button,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  message,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { departmentLabel } from '../lib/departments';
import { useCan } from '../auth/useCan';
import { hKeys, hdel, hget, hpatch, hpost, hput, qs } from './api';
import type { Employee } from './api';
import { QueryState, useDepartments, useStaffError } from './common';
import { DateInput } from '../components/DateInput';

interface FormValues {
  firstName: string;
  lastName: string;
  matricule?: string;
  departmentId?: string;
  position?: string;
  phone?: string;
  email?: string;
  hireDate?: string;
  contractType?: string;
  salaryAmount?: number;
  idNumber?: string;
}

/**
 * Employee files (OP-40): search, create / edit, kiosk PIN, logical deactivation. Salary and the
 * identity number are only shown (and sent) with `hr.sensitive.read`.
 */
export function EmployeesTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('staff');
  const { can } = useCan();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const [q, setQ] = useState('');
  const [dept, setDept] = useState<string | undefined>();
  const [showInactive, setShowInactive] = useState(false);
  const [edit, setEdit] = useState<Employee | 'new' | null>(null);
  const [pinFor, setPinFor] = useState<Employee | null>(null);
  const [form] = Form.useForm<FormValues>();
  const [pinForm] = Form.useForm<{ pin: string }>();
  const departments = useDepartments(propertyId);
  const canManage = can('hr.manage');
  const sensitive = can('hr.sensitive.read');

  const list = useQuery({
    queryKey: [...hKeys.employees, { q, dept, showInactive, propertyId }],
    queryFn: () =>
      hget<{ items: Employee[] }>(
        `/employees${qs({ q: q || undefined, departmentId: dept, propertyId, active: showInactive ? undefined : 'true', limit: 200 })}`,
      ),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: hKeys.all });
  const save = useMutation({
    mutationFn: (v: FormValues) => {
      const body = {
        ...v,
        departmentId: v.departmentId ?? null,
        ...(sensitive ? { salaryCurrency: v.salaryAmount !== undefined ? 'XOF' : undefined } : {}),
      };
      return edit && edit !== 'new'
        ? hpatch<Employee>(`/employees/${edit.id}`, body)
        : hpost<Employee>('/employees', body);
    },
    onSuccess: () => {
      void message.success(t('employees.saved'));
      setEdit(null);
      refresh();
    },
    onError: (e) => void message.error(staffError(e)),
  });
  const toggle = useMutation({
    mutationFn: (e: Employee) =>
      e.isActive ? hdel(`/employees/${e.id}`) : hpost(`/employees/${e.id}/reactivate`),
    onSuccess: refresh,
    onError: (e) => void message.error(staffError(e)),
  });
  const setPin = useMutation({
    mutationFn: (v: { id: string; pin: string }) => hput(`/employees/${v.id}/pin`, { pin: v.pin }),
    onSuccess: () => {
      void message.success(t('employees.pinSaved'));
      setPinFor(null);
      refresh();
    },
    onError: (e) => void message.error(staffError(e)),
  });
  const unlock = useMutation({
    mutationFn: (id: string) => hpost(`/employees/${id}/pin/unlock`),
    onSuccess: () => {
      void message.success(t('employees.unlocked'));
      refresh();
    },
    onError: (e) => void message.error(staffError(e)),
  });

  const open = (e: Employee | 'new') => {
    form.resetFields();
    if (e !== 'new')
      form.setFieldsValue({
        firstName: e.firstName,
        lastName: e.lastName,
        matricule: e.matricule ?? undefined,
        departmentId: e.departmentId ?? undefined,
        position: e.position ?? undefined,
        phone: e.phone ?? undefined,
        email: e.email ?? undefined,
        hireDate: e.hireDate ?? undefined,
        contractType: e.contractType ?? undefined,
        ...(e.sensitive?.salaryAmount != null ? { salaryAmount: e.sensitive.salaryAmount } : {}),
      });
    setEdit(e);
  };

  return (
    <>
      <Space wrap style={{ marginBottom: 12 }}>
        <Input.Search
          allowClear
          aria-label={t('employees.search')}
          placeholder={t('employees.search')}
          onSearch={setQ}
          style={{ width: 240 }}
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
        <Space>
          <Switch
            aria-label={t('employees.showInactive')}
            checked={showInactive}
            onChange={setShowInactive}
          />
          {t('employees.showInactive')}
        </Space>
        {canManage ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => open('new')}>
            {t('employees.new')}
          </Button>
        ) : null}
      </Space>
      <QueryState
        loading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refetch()}
        empty={!!list.data && !list.data.items.length}
        emptyText={t('employees.empty')}
      >
        <Table<Employee>
          rowKey="id"
          size="small"
          scroll={{ x: 'max-content' }}
          dataSource={list.data?.items ?? []}
          pagination={{ pageSize: 20, hideOnSinglePage: true }}
          columns={[
            { title: t('employees.matricule'), dataIndex: 'matricule', width: 110 },
            {
              title: t('employees.name'),
              render: (_: unknown, e) => (
                <Space>
                  {e.name}
                  {!e.isActive ? <Tag>{t('employees.inactive')}</Tag> : null}
                  {e.userId ? <Tag color="blue">{t('employees.account')}</Tag> : null}
                </Space>
              ),
            },
            { title: t('department'), render: (_: unknown, e) => e.department ? departmentLabel(e.department) : '—' },
            {
              title: t('employees.position'),
              dataIndex: 'position',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('employees.phone'),
              dataIndex: 'phone',
              render: (v: string | null) => v ?? '—',
            },
            {
              title: t('employees.pin'),
              render: (_: unknown, e) =>
                e.pinLockedUntil ? (
                  <Tag color="red">{t('employees.locked')}</Tag>
                ) : e.hasPin ? (
                  <Tag color="green">{t('employees.pinSet')}</Tag>
                ) : (
                  <Tag>{t('employees.noPin')}</Tag>
                ),
            },
            ...(sensitive
              ? [
                  {
                    title: t('employees.salary'),
                    render: (_: unknown, e: Employee) =>
                      e.sensitive?.salaryAmount != null
                        ? `${new Intl.NumberFormat('fr-FR').format(e.sensitive.salaryAmount)} ${e.sensitive.salaryCurrency ?? ''}`
                        : '—',
                  },
                ]
              : []),
            ...(canManage
              ? [
                  {
                    title: '',
                    key: 'actions',
                    render: (_: unknown, e: Employee) => (
                      <Space wrap>
                        <Button size="small" onClick={() => open(e)}>
                          {t('edit')}
                        </Button>
                        <Button
                          size="small"
                          icon={<KeyOutlined />}
                          aria-label={t('employees.setPin')}
                          onClick={() => {
                            pinForm.resetFields();
                            setPinFor(e);
                          }}
                        >
                          {t('employees.pin')}
                        </Button>
                        {e.pinLockedUntil ? (
                          <Button size="small" onClick={() => unlock.mutate(e.id)}>
                            {t('employees.unlock')}
                          </Button>
                        ) : null}
                        <Button size="small" danger={e.isActive} onClick={() => toggle.mutate(e)}>
                          {e.isActive ? t('employees.deactivate') : t('employees.reactivate')}
                        </Button>
                      </Space>
                    ),
                  },
                ]
              : []),
          ]}
        />
      </QueryState>
      <Modal
        open={!!edit}
        title={edit === 'new' ? t('employees.new') : t('employees.edit')}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={save.isPending}
        onCancel={() => setEdit(null)}
        onOk={() =>
          void form.validateFields().then(
            (v) => save.mutate(v),
            () => undefined,
          )
        }
        destroyOnHidden
      >
        <Form form={form} layout="vertical">
          <Space align="start" wrap style={{ width: '100%' }}>
            <Form.Item
              name="firstName"
              label={t('employees.firstName')}
              rules={[{ required: true, message: t('required') }]}
            >
              <Input />
            </Form.Item>
            <Form.Item
              name="lastName"
              label={t('employees.lastName')}
              rules={[{ required: true, message: t('required') }]}
            >
              <Input />
            </Form.Item>
          </Space>
          <Form.Item name="departmentId" label={t('department')}>
            <Select
              allowClear
              options={(departments.data ?? []).map((d) => ({ value: d.id, label: d.name }))}
            />
          </Form.Item>
          <Space align="start" wrap>
            <Form.Item name="matricule" label={t('employees.matricule')}>
              <Input />
            </Form.Item>
            <Form.Item name="position" label={t('employees.position')}>
              <Input />
            </Form.Item>
          </Space>
          <Space align="start" wrap>
            <Form.Item name="phone" label={t('employees.phone')}>
              <Input />
            </Form.Item>
            <Form.Item
              name="email"
              label={t('employees.email')}
              rules={[{ type: 'email', message: t('invalidEmail') }]}
            >
              <Input />
            </Form.Item>
          </Space>
          <Space align="start" wrap>
            <Form.Item name="hireDate" label={t('employees.hireDate')}>
              <DateInput />
            </Form.Item>
            <Form.Item name="contractType" label={t('employees.contract')}>
              <Input />
            </Form.Item>
          </Space>
          {sensitive ? (
            <Space align="start" wrap>
              <Form.Item name="salaryAmount" label={t('employees.salary')}>
                <InputNumber min={0} precision={0} style={{ width: 160 }} addonAfter="XOF" />
              </Form.Item>
              <Form.Item name="idNumber" label={t('employees.idNumber')}>
                <Input autoComplete="off" />
              </Form.Item>
            </Space>
          ) : null}
        </Form>
      </Modal>
      <Modal
        open={!!pinFor}
        title={t('employees.setPin')}
        okText={t('save')}
        cancelText={t('cancel')}
        confirmLoading={setPin.isPending}
        onCancel={() => setPinFor(null)}
        onOk={() =>
          void pinForm.validateFields().then(
            (v) => pinFor && setPin.mutate({ id: pinFor.id, pin: v.pin }),
            () => undefined,
          )
        }
        destroyOnHidden
      >
        <Form form={pinForm} layout="vertical" preserve={false}>
          <Form.Item
            name="pin"
            label={t('employees.pin')}
            extra={t('employees.pinHelp')}
            rules={[
              { required: true, message: t('required') },
              { pattern: /^\d{4,8}$/, message: t('employees.pinFormat') },
            ]}
          >
            <Input.Password inputMode="numeric" maxLength={8} autoComplete="new-password" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
