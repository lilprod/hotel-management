import { MergeCellsOutlined, PlusOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Flex,
  Form,
  Input,
  List,
  Modal,
  Select,
  Space,
  Table,
  Tag,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';

import { EmptyState, PageHeader } from '@hm/ui';

import { useApiError } from '../../auth/useApiError';
import { useCan } from '../../auth/useCan';
import { post } from '../../reservations/api';
import { AlertTags } from './AlertTags';
import { crmKeys, useDuplicates, useGuestList } from './api';
import type { DuplicatePair, Guest, GuestFilters } from './api';
import { MergeDialog } from './MergeDialog';

type StatusFilter = 'all' | 'blacklisted' | 'vip';

function filtersOf(search: string, status: StatusFilter, tag: string): GuestFilters {
  return {
    ...(search.trim().length >= 2 ? { search: search.trim() } : {}),
    ...(status === 'blacklisted' ? { blacklisted: true } : {}),
    ...(status === 'vip' ? { vip: true } : {}),
    ...(tag.trim() ? { tag: tag.trim() } : {}),
  };
}

const guestName = (g: { firstName: string; lastName: string }) =>
  `${g.lastName.toUpperCase()} ${g.firstName}`;

/** Duplicate candidates (same e-mail / phone / similar name) with a shortcut to the merge dialog. */
function DuplicatesModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation('crm');
  const toMessage = useApiError();
  const navigate = useNavigate();
  const q = useDuplicates(open);
  const [pair, setPair] = useState<DuplicatePair | null>(null);
  // The profile with the most reservations is the natural target.
  const roles = (p: DuplicatePair) =>
    p.a.reservations >= p.b.reservations
      ? { target: p.a, source: p.b }
      : { target: p.b, source: p.a };
  return (
    <>
      <Modal
        open={open}
        onCancel={onClose}
        footer={null}
        title={t('duplicates.title')}
        width={720}
        style={{ maxWidth: 'calc(100vw - 16px)' }}
      >
        {q.isError ? <Alert type="error" showIcon message={toMessage(q.error)} /> : null}
        <List
          loading={q.isLoading}
          dataSource={q.data?.items ?? []}
          locale={{
            emptyText: (
              <EmptyState title={t('duplicates.empty')} description={t('duplicates.emptyHint')} />
            ),
          }}
          renderItem={(p) => (
            <List.Item
              data-testid="duplicate-pair"
              actions={[
                <Button key="merge" size="small" type="primary" onClick={() => setPair(p)}>
                  {t('duplicates.compare')}
                </Button>,
              ]}
            >
              <List.Item.Meta
                title={
                  <Space wrap>
                    <span>{guestName(p.a)}</span>
                    <span>/</span>
                    <span>{guestName(p.b)}</span>
                  </Space>
                }
                description={
                  <Space wrap size={4}>
                    {p.reasons.map((r) => (
                      <Tag key={r}>{t(`duplicates.reason.${r}`)}</Tag>
                    ))}
                    <span>{[p.a.email, p.a.phone].filter(Boolean).join(' · ')}</span>
                  </Space>
                }
              />
            </List.Item>
          )}
        />
      </Modal>
      {pair ? (
        <MergeDialog
          open
          sourceId={roles(pair).source.id}
          targetId={roles(pair).target.id}
          onClose={() => setPair(null)}
          onMerged={(id) => {
            setPair(null);
            onClose();
            navigate(`/guests/${id}`);
          }}
        />
      ) : null}
    </>
  );
}

function NewGuestModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation('crm');
  const { message } = AntApp.useApp();
  const toMessage = useApiError();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form] = Form.useForm<{
    firstName: string;
    lastName: string;
    phone?: string;
    email?: string;
  }>();
  const create = useMutation({
    mutationFn: (v: { firstName: string; lastName: string; phone?: string; email?: string }) =>
      post<Guest>('/guests', {
        firstName: v.firstName,
        lastName: v.lastName,
        ...(v.phone ? { phone: v.phone } : {}),
        ...(v.email ? { email: v.email } : {}),
      }),
    onSuccess: (g) => {
      void message.success(t('list.created'));
      void qc.invalidateQueries({ queryKey: crmKeys.guests });
      form.resetFields();
      onClose();
      navigate(`/guests/${g.id}`);
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <Modal
      open={open}
      title={t('list.new')}
      onCancel={onClose}
      okText={t('common.save')}
      cancelText={t('common.cancel')}
      confirmLoading={create.isPending}
      onOk={() => void form.validateFields().then((v) => create.mutate(v))}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" requiredMark={false}>
        <Form.Item
          name="lastName"
          label={t('fields.lastName')}
          rules={[{ required: true, message: t('common.required') }]}
        >
          <Input />
        </Form.Item>
        <Form.Item
          name="firstName"
          label={t('fields.firstName')}
          rules={[{ required: true, message: t('common.required') }]}
        >
          <Input />
        </Form.Item>
        <Form.Item name="phone" label={t('fields.phone')}>
          <Input inputMode="tel" />
        </Form.Item>
        <Form.Item
          name="email"
          label={t('fields.email')}
          rules={[{ type: 'email', message: t('common.invalidEmail') }]}
        >
          <Input inputMode="email" />
        </Form.Item>
      </Form>
    </Modal>
  );
}

/** « Clients » (OP-30): search, filters (blacklist / VIP / tag), guest list, duplicates, creation. */
export function GuestsPage() {
  const { t } = useTranslation('crm');
  const toMessage = useApiError();
  const { can } = useCan();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [tag, setTag] = useState('');
  const [creating, setCreating] = useState(false);
  const [showDuplicates, setShowDuplicates] = useState(false);
  const filters = filtersOf(search, status, tag);
  const list = useGuestList(filters);
  const items = list.data?.pages.flatMap((p) => p.items) ?? [];
  const filtered = Object.keys(filters).length > 0;

  return (
    <>
      <PageHeader
        title={t('list.title')}
        subtitle={t('list.subtitle')}
        actions={
          <>
            {can('guests.merge') ? (
              <Button icon={<MergeCellsOutlined />} onClick={() => setShowDuplicates(true)}>
                {t('duplicates.open')}
              </Button>
            ) : null}
            {can('guests.create') ? (
              <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
                {t('list.new')}
              </Button>
            ) : null}
          </>
        }
      />
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <Input
          allowClear
          prefix={<SearchOutlined />}
          aria-label={t('list.search')}
          placeholder={t('list.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: '1 1 260px', maxWidth: 420 }}
        />
        <Select<StatusFilter>
          aria-label={t('list.filterStatus')}
          value={status}
          onChange={setStatus}
          style={{ minWidth: 170 }}
          options={[
            { value: 'all', label: t('list.statusAll') },
            { value: 'blacklisted', label: t('alerts.blacklisted') },
            { value: 'vip', label: t('alerts.vip') },
          ]}
        />
        <Input
          allowClear
          aria-label={t('list.filterTag')}
          placeholder={t('list.filterTag')}
          value={tag}
          onChange={(e) => setTag(e.target.value)}
          style={{ width: 160 }}
        />
      </Flex>
      {search.trim().length === 1 ? (
        <Alert type="info" showIcon message={t('list.minChars')} style={{ marginBottom: 12 }} />
      ) : null}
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
      <Table<Guest>
        rowKey="id"
        loading={list.isLoading}
        dataSource={items}
        pagination={false}
        scroll={{ x: 'max-content' }}
        locale={{
          emptyText: (
            <EmptyState
              title={filtered ? t('list.noResult') : t('list.empty')}
              description={filtered ? t('list.noResultHint') : t('list.emptyHint')}
            />
          ),
        }}
        columns={[
          {
            title: t('list.name'),
            key: 'name',
            render: (_: unknown, g) => (
              <Space direction="vertical" size={0}>
                <Link to={`/guests/${g.id}`}>
                  <strong>{guestName(g)}</strong>
                </Link>
                <AlertTags alerts={g.alerts} reason={g.blacklistReason} />
              </Space>
            ),
          },
          {
            title: t('list.contact'),
            key: 'contact',
            render: (_: unknown, g) => (
              <Space direction="vertical" size={0}>
                <span>{g.phone ?? '—'}</span>
                <span style={{ overflowWrap: 'anywhere' }}>{g.email ?? ''}</span>
              </Space>
            ),
          },
          {
            title: t('list.tags'),
            key: 'tags',
            render: (_: unknown, g) => (
              <Space size={4} wrap>
                {g.tags.map((x) => (
                  <Tag key={x}>{x}</Tag>
                ))}
              </Space>
            ),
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
      <NewGuestModal open={creating} onClose={() => setCreating(false)} />
      {can('guests.merge') ? (
        <DuplicatesModal open={showDuplicates} onClose={() => setShowDuplicates(false)} />
      ) : null}
    </>
  );
}
