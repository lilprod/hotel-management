import { PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { EmptyState, PageHeader } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { del } from './api';
import type { Page } from './api';
import { formatDayShort, get, patch, post, qs } from '../../reservations/api';
import { useActiveProperty } from '../../reservations/property';
import { useRatePlans } from '../../reservations/refs';
import { money } from '../billing/model';
import { crmKeys } from './api';

const { Text, Paragraph } = Typography;

interface Contact {
  name?: string | null;
  position?: string | null;
  email?: string | null;
  phone?: string | null;
}
export interface Company {
  id: string;
  name: string;
  taxId: string | null;
  address: string | null;
  contact: Contact | null;
  creditLimit: number | null;
  currency: string;
  ratePlanId: string | null;
  ratePlanName: string | null;
  conditions: string | null;
  paymentTermsDays: number | null;
  /** Null without `city_ledger.read`. */
  balance: number | null;
  createdAt: string;
}
interface CompanyDetail extends Company {
  reservations: { total: number; active: number };
  accounts:
    | {
        folioId: string;
        propertyId: string;
        number: string;
        status: string;
        currency: string;
        balance: number;
      }[]
    | null;
}
interface CompanyReservation {
  id: string;
  number: string;
  status: string;
  arrival: string;
  departure: string;
  rooms: number;
  booker: string | null;
}

interface FormValues {
  name: string;
  taxId?: string;
  address?: string;
  contactName?: string;
  contactPosition?: string;
  contactEmail?: string;
  contactPhone?: string;
  creditLimit?: number | null;
  ratePlanId?: string;
  conditions?: string;
  paymentTermsDays?: number | null;
}

const clean = (s?: string) => (s?.trim() ? s.trim() : null);

function toBody(v: FormValues) {
  const contact = {
    name: clean(v.contactName),
    position: clean(v.contactPosition),
    email: clean(v.contactEmail),
    phone: clean(v.contactPhone),
  };
  return {
    name: v.name.trim(),
    taxId: clean(v.taxId),
    address: clean(v.address),
    contact: Object.values(contact).some(Boolean) ? contact : null,
    creditLimit: v.creditLimit ?? null,
    ratePlanId: v.ratePlanId ?? null,
    conditions: clean(v.conditions),
    paymentTermsDays: v.paymentTermsDays ?? null,
  };
}

function CompanyFormModal({
  company,
  open,
  onClose,
}: {
  company: Company | null;
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const qc = useQueryClient();
  const { propertyId } = useActiveProperty();
  const plans = useRatePlans(propertyId);
  const [form] = Form.useForm<FormValues>();
  const save = useMutation({
    mutationFn: (v: FormValues) =>
      company
        ? patch<Company>(`/companies/${company.id}`, toBody(v))
        : post<Company>('/companies', toBody(v)),
    onSuccess: () => {
      void message.success(t('companies.saved'));
      void qc.invalidateQueries({ queryKey: crmKeys.companies });
      onClose();
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const c = company;
  return (
    <Modal
      open={open}
      title={c ? t('companies.edit') : t('companies.new')}
      onCancel={onClose}
      okText={t('common.save')}
      cancelText={t('common.cancel')}
      confirmLoading={save.isPending}
      onOk={() => void form.validateFields().then((v) => save.mutate(v))}
      destroyOnHidden
      width={640}
      style={{ maxWidth: 'calc(100vw - 16px)' }}
    >
      <Form
        form={form}
        layout="vertical"
        requiredMark={false}
        initialValues={{
          name: c?.name ?? '',
          taxId: c?.taxId ?? '',
          address: c?.address ?? '',
          contactName: c?.contact?.name ?? '',
          contactPosition: c?.contact?.position ?? '',
          contactEmail: c?.contact?.email ?? '',
          contactPhone: c?.contact?.phone ?? '',
          creditLimit: c?.creditLimit ?? null,
          ratePlanId: c?.ratePlanId ?? undefined,
          conditions: c?.conditions ?? '',
          paymentTermsDays: c?.paymentTermsDays ?? null,
        }}
      >
        <Form.Item
          name="name"
          label={t('companies.name')}
          rules={[{ required: true, min: 2, message: t('common.required') }]}
        >
          <Input />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item name="taxId" label={t('companies.taxId')} style={{ flex: '1 1 180px' }}>
            <Input />
          </Form.Item>
          <Form.Item
            name="paymentTermsDays"
            label={t('companies.paymentTerms')}
            style={{ flex: '1 1 160px' }}
          >
            <InputNumber
              min={0}
              max={365}
              precision={0}
              style={{ width: '100%' }}
              addonAfter={t('companies.days')}
            />
          </Form.Item>
        </Flex>
        <Form.Item name="address" label={t('fields.address')}>
          <Input />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item
            name="contactName"
            label={t('companies.contactName')}
            style={{ flex: '1 1 180px' }}
          >
            <Input />
          </Form.Item>
          <Form.Item
            name="contactPosition"
            label={t('companies.contactPosition')}
            style={{ flex: '1 1 180px' }}
          >
            <Input />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          <Form.Item
            name="contactEmail"
            label={t('fields.email')}
            style={{ flex: '1 1 220px' }}
            rules={[{ type: 'email', message: t('common.invalidEmail') }]}
          >
            <Input inputMode="email" />
          </Form.Item>
          <Form.Item name="contactPhone" label={t('fields.phone')} style={{ flex: '1 1 160px' }}>
            <Input inputMode="tel" />
          </Form.Item>
        </Flex>
        <Flex gap={12} wrap>
          <Form.Item
            name="creditLimit"
            label={t('companies.creditLimit')}
            style={{ flex: '1 1 200px' }}
          >
            <InputNumber
              min={0}
              precision={0}
              style={{ width: '100%' }}
              addonAfter={c?.currency ?? 'XOF'}
            />
          </Form.Item>
          <Form.Item
            name="ratePlanId"
            label={t('companies.ratePlan')}
            style={{ flex: '1 1 200px' }}
          >
            <Select
              allowClear
              loading={plans.isLoading}
              options={(plans.data ?? []).map((p) => ({
                value: p.id,
                label: `${p.code} — ${p.name}`,
              }))}
            />
          </Form.Item>
        </Flex>
        <Form.Item name="conditions" label={t('companies.conditions')}>
          <Input.TextArea rows={3} maxLength={2000} />
        </Form.Item>
      </Form>
    </Modal>
  );
}

function CompanyDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation('crm');
  const toMessage = useApiError();
  const detail = useQuery({
    queryKey: ['crm', 'company', id],
    queryFn: () => get<CompanyDetail>(`/companies/${id}`),
  });
  const resv = useInfiniteQuery({
    queryKey: ['crm', 'company', id, 'reservations'],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      get<Page<CompanyReservation>>(
        `/companies/${id}/reservations${qs({ limit: 10, cursor: pageParam })}`,
      ),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const d = detail.data;
  const rows = resv.data?.pages.flatMap((p) => p.items) ?? [];
  return (
    <Drawer
      open
      onClose={onClose}
      width={560}
      title={d?.name ?? t('companies.title')}
      styles={{ body: { padding: 16 } }}
    >
      {detail.isError ? <Alert type="error" showIcon message={toMessage(detail.error)} /> : null}
      {detail.isLoading || !d ? (
        detail.isError ? null : (
          <Skeleton active />
        )
      ) : (
        <Flex vertical gap={16}>
          <Descriptions size="small" column={1} bordered>
            <Descriptions.Item label={t('companies.taxId')}>{d.taxId ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('fields.address')}>{d.address ?? '—'}</Descriptions.Item>
            <Descriptions.Item label={t('companies.contact')}>
              {d.contact
                ? [d.contact.name, d.contact.position, d.contact.email, d.contact.phone]
                    .filter(Boolean)
                    .join(' · ')
                : '—'}
            </Descriptions.Item>
            <Descriptions.Item label={t('companies.ratePlan')}>
              {d.ratePlanName ?? t('companies.noRatePlan')}
            </Descriptions.Item>
            <Descriptions.Item label={t('companies.creditLimit')}>
              {d.creditLimit === null ? t('companies.noLimit') : money(d.creditLimit, d.currency)}
            </Descriptions.Item>
            <Descriptions.Item label={t('companies.paymentTerms')}>
              {d.paymentTermsDays === null
                ? '—'
                : t('companies.daysValue', { count: d.paymentTermsDays })}
            </Descriptions.Item>
            <Descriptions.Item label={t('companies.conditions')}>
              <span style={{ whiteSpace: 'pre-wrap' }}>{d.conditions ?? '—'}</span>
            </Descriptions.Item>
            <Descriptions.Item label={t('companies.balance')}>
              {d.balance === null ? (
                <Text type="secondary">{t('companies.balanceHidden')}</Text>
              ) : (
                <strong>{money(d.balance, d.currency)}</strong>
              )}
              {d.balance !== null && d.creditLimit !== null && d.balance > d.creditLimit ? (
                <Tag color="red" style={{ marginLeft: 8 }}>
                  {t('companies.overLimit')}
                </Tag>
              ) : null}
            </Descriptions.Item>
          </Descriptions>
          {d.accounts && d.accounts.length ? (
            <Table
              size="small"
              rowKey="folioId"
              pagination={false}
              title={() => t('companies.accounts')}
              dataSource={d.accounts}
              scroll={{ x: 'max-content' }}
              columns={[
                { title: t('companies.accountNumber'), dataIndex: 'number' },
                {
                  title: t('companies.balance'),
                  key: 'b',
                  align: 'right' as const,
                  render: (_: unknown, a) => money(a.balance, a.currency),
                },
              ]}
            />
          ) : d.accounts ? (
            <Text type="secondary">{t('companies.noAccount')}</Text>
          ) : null}
          <div>
            <Text strong>
              {t('companies.reservations', {
                total: d.reservations.total,
                active: d.reservations.active,
              })}
            </Text>
            <List<CompanyReservation>
              size="small"
              loading={resv.isLoading}
              dataSource={rows}
              locale={{ emptyText: t('companies.noReservations') }}
              renderItem={(r) => (
                <List.Item>
                  <Space direction="vertical" size={0}>
                    <span>
                      <strong>{r.number}</strong> <Tag>{r.status}</Tag>
                    </span>
                    <Text type="secondary">
                      {formatDayShort(r.arrival, i18n.language)} →{' '}
                      {formatDayShort(r.departure, i18n.language)}
                      {r.booker ? ` · ${r.booker}` : ''}
                    </Text>
                  </Space>
                </List.Item>
              )}
            />
            {resv.hasNextPage ? (
              <Button
                size="small"
                loading={resv.isFetchingNextPage}
                onClick={() => void resv.fetchNextPage()}
              >
                {t('common.loadMore')}
              </Button>
            ) : null}
          </div>
        </Flex>
      )}
    </Drawer>
  );
}

/** « Sociétés » (OP-34): conditions, NIF, contact, negotiated rate plan, credit ceiling, ledger balance. */
export function CompaniesPage() {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Company | 'new' | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const q = search.trim();
  const list = useInfiniteQuery({
    queryKey: [...crmKeys.companies, q],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      get<Page<Company>>(`/companies${qs({ search: q, limit: 25, cursor: pageParam })}`),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const remove = useMutation({
    mutationFn: (id: string) => del(`/companies/${id}`),
    onSuccess: () => {
      void message.success(t('companies.deleted'));
      void qc.invalidateQueries({ queryKey: crmKeys.companies });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const showBalance = items.some((c) => c.balance !== null);
  return (
    <>
      <PageHeader
        title={t('companies.title')}
        subtitle={t('companies.subtitle')}
        actions={
          can('guests.create') ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setEditing('new')}>
              {t('companies.new')}
            </Button>
          ) : null
        }
      />
      <Flex style={{ marginBottom: 16 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          aria-label={t('companies.search')}
          placeholder={t('companies.search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 260px', maxWidth: 420 }}
        />
      </Flex>
      {list.isError ? (
        <Alert
          type="error"
          showIcon
          message={toMessage(list.error)}
          action={
            <Button size="small" onClick={() => void list.refetch()}>
              {t('common.retry')}
            </Button>
          }
          style={{ marginBottom: 12 }}
        />
      ) : null}
      <Table<Company>
        rowKey="id"
        loading={list.isLoading}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{
          emptyText: (
            <EmptyState
              title={q ? t('companies.noResult') : t('companies.empty')}
              description={q ? undefined : t('companies.emptyHint')}
            />
          ),
        }}
        columns={[
          {
            title: t('companies.name'),
            key: 'name',
            render: (_: unknown, c) => (
              <Space direction="vertical" size={0}>
                <Button
                  type="link"
                  style={{ padding: 0, height: 'auto' }}
                  onClick={() => setOpenId(c.id)}
                >
                  <strong>{c.name}</strong>
                </Button>
                <Text type="secondary">{c.taxId ?? ''}</Text>
              </Space>
            ),
          },
          {
            title: t('companies.contact'),
            key: 'contact',
            render: (_: unknown, c) => (
              <Space direction="vertical" size={0}>
                <span>{c.contact?.name ?? '—'}</span>
                <Text type="secondary" style={{ overflowWrap: 'anywhere' }}>
                  {c.contact?.email ?? ''}
                </Text>
              </Space>
            ),
          },
          {
            title: t('companies.ratePlan'),
            key: 'rp',
            render: (_: unknown, c) => c.ratePlanName ?? '—',
          },
          {
            title: t('companies.creditLimit'),
            key: 'cl',
            align: 'right' as const,
            render: (_: unknown, c) =>
              c.creditLimit === null ? '—' : money(c.creditLimit, c.currency),
          },
          ...(showBalance
            ? [
                {
                  title: t('companies.balance'),
                  key: 'bal',
                  align: 'right' as const,
                  render: (_: unknown, c: Company) =>
                    c.balance === null ? '—' : money(c.balance, c.currency),
                },
              ]
            : []),
          {
            title: '',
            key: 'actions',
            render: (_: unknown, c) =>
              can('guests.update') ? (
                <Space>
                  <Button size="small" onClick={() => setEditing(c)}>
                    {t('common.edit')}
                  </Button>
                  <Popconfirm
                    title={t('companies.deleteTitle', { name: c.name })}
                    okText={t('common.delete')}
                    cancelText={t('common.cancel')}
                    okButtonProps={{ danger: true }}
                    onConfirm={() => remove.mutate(c.id)}
                  >
                    <Button size="small" danger>
                      {t('common.delete')}
                    </Button>
                  </Popconfirm>
                </Space>
              ) : null,
          },
        ]}
      />
      {list.hasNextPage ? (
        <Flex justify="center" style={{ marginTop: 16 }}>
          <Button loading={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>
            {t('common.loadMore')}
          </Button>
        </Flex>
      ) : null}
      {editing ? (
        <CompanyFormModal
          company={editing === 'new' ? null : editing}
          open
          onClose={() => setEditing(null)}
        />
      ) : null}
      {openId ? <CompanyDrawer id={openId} onClose={() => setOpenId(null)} /> : null}
      <Paragraph type="secondary" style={{ marginTop: 16 }}>
        {t('companies.ledgerNote')}
      </Paragraph>
    </>
  );
}
