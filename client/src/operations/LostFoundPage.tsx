import { PlusOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Descriptions,
  Drawer,
  Flex,
  Form,
  Image,
  Input,
  Modal,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  Timeline,
  Upload,
} from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { get, opsKeys, post, qs, useOpsError } from './api';
import type { FoundItem, FoundItemDetail, Page } from './api';
import { NoProperty, QueryState, fmtDateTime, useRooms } from './common';

type ListResult = Page<FoundItem> & { dueCount: number };

const STATUS_COLORS: Record<string, string> = {
  FOUND: 'blue',
  CLAIMED: 'gold',
  RETURNED: 'green',
  DISPOSED: 'default',
};

export function FoundStatusTag({ status }: { status: string }) {
  const { t } = useTranslation('operations');
  return <Tag color={STATUS_COLORS[status]}>{t(`lf.status.${status}`)}</Tag>;
}

/** Lost & found register (EX-33): declaration, storage, restitution, destruction / donation. */
export function LostFoundPage() {
  const { t, i18n } = useTranslation('operations');
  const toMessage = useOpsError();
  const { can } = useCan();
  const { propertyId } = useActiveProperty();
  const [status, setStatus] = useState<string>();
  const [due, setDue] = useState(false);
  const [text, setText] = useState('');
  const [declaring, setDeclaring] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: [...opsKeys.found, propertyId, status, due, text],
    queryFn: () =>
      get<ListResult>(
        `/lost-found${qs({ propertyId, status, due: due ? 'true' : undefined, q: text.trim() || undefined, limit: 200 })}`,
      ),
    enabled: !!propertyId,
  });

  return (
    <>
      <PageHeader
        title={t('lf.title')}
        subtitle={t('lf.subtitle')}
        actions={
          can('lost_found.declare') ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setDeclaring(true)}>
              {t('lf.declare')}
            </Button>
          ) : null
        }
      />
      <Flex gap={12} wrap align="center" style={{ marginBottom: 16 }}>
        <PropertySelect />
        <Select
          allowClear
          aria-label={t('lf.statusLabel')}
          placeholder={t('lf.statusLabel')}
          value={status}
          onChange={setStatus}
          style={{ minWidth: 170 }}
          options={['FOUND', 'CLAIMED', 'RETURNED', 'DISPOSED'].map((s) => ({
            value: s,
            label: t(`lf.status.${s}`),
          }))}
        />
        <Input.Search
          allowClear
          aria-label={t('lf.search')}
          placeholder={t('lf.search')}
          onSearch={setText}
          style={{ maxWidth: 240 }}
        />
        <label>
          <Space>
            <Switch checked={due} onChange={setDue} aria-label={t('lf.dueOnly')} />
            {t('lf.dueOnly')} ({list.data?.dueCount ?? 0})
          </Space>
        </label>
      </Flex>
      {!propertyId ? (
        <NoProperty />
      ) : (
        <QueryState
          loading={list.isLoading}
          error={list.isError}
          errorMessage={list.isError ? toMessage(list.error) : undefined}
          onRetry={() => void list.refetch()}
          empty={(list.data?.items.length ?? 0) === 0}
          emptyText={t('lf.empty')}
        >
          <Table<FoundItem>
            rowKey="id"
            size="small"
            pagination={false}
            dataSource={list.data?.items ?? []}
            scroll={{ x: 'max-content' }}
            columns={[
              { title: t('lf.description'), dataIndex: 'description' },
              {
                title: t('lf.room'),
                key: 'room',
                render: (_: unknown, i) => i.roomNumber ?? i.location ?? '—',
              },
              {
                title: t('lf.foundAt'),
                key: 'foundAt',
                render: (_: unknown, i) => fmtDateTime(i.foundAt, i18n.language),
              },
              {
                title: t('lf.storage'),
                key: 'storage',
                render: (_: unknown, i) => i.storageLocation ?? '—',
              },
              {
                title: t('lf.statusLabel'),
                key: 'status',
                render: (_: unknown, i) => (
                  <Space wrap>
                    <FoundStatusTag status={i.status} />
                    {i.dueForDisposal ? <Tag color="red">{t('lf.due')}</Tag> : null}
                  </Space>
                ),
              },
              {
                title: t('actions'),
                key: 'actions',
                render: (_: unknown, i) => (
                  <Button size="small" onClick={() => setOpenId(i.id)}>
                    {t('lf.open')}
                  </Button>
                ),
              },
            ]}
          />
        </QueryState>
      )}
      {declaring && propertyId ? (
        <DeclareFoundModal propertyId={propertyId} onClose={() => setDeclaring(false)} />
      ) : null}
      {openId ? <ItemDrawer id={openId} onClose={() => setOpenId(null)} /> : null}
    </>
  );
}

/** Declaration of a found item (also used from the housekeeping mobile view, room prefilled). */
export function DeclareFoundModal({
  propertyId,
  room,
  onClose,
}: {
  propertyId: string;
  room?: { id: string; number: string };
  onClose: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const qc = useQueryClient();
  const rooms = useRooms(propertyId);
  const [description, setDescription] = useState('');
  const [roomId, setRoomId] = useState<string | undefined>(room?.id);
  const [storage, setStorage] = useState('');
  const [location, setLocation] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const run = useMutation({
    mutationFn: async () => {
      const item = await post<FoundItem>('/lost-found', {
        propertyId,
        description: description.trim(),
        ...(roomId ? { roomId } : {}),
        ...(storage.trim() ? { storageLocation: storage.trim() } : {}),
        ...(location.trim() ? { location: location.trim() } : {}),
      });
      if (photo) {
        const fd = new FormData();
        fd.append('file', photo);
        await post(`/lost-found/${item.id}/photos`, fd);
      }
      return item;
    },
    onSuccess: () => {
      void message.success(t('lf.declared'));
      void qc.invalidateQueries({ queryKey: opsKeys.found });
      onClose();
    },
  });
  return (
    <Modal
      open
      title={t('lf.declareTitle')}
      onCancel={onClose}
      okText={t('lf.declareConfirm')}
      cancelText={t('close')}
      okButtonProps={{ disabled: description.trim().length < 2, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('lf.description')} required>
          <Input
            aria-label={t('lf.description')}
            value={description}
            maxLength={500}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('lf.room')}>
          <Select
            allowClear
            showSearch
            optionFilterProp="label"
            aria-label={t('lf.room')}
            value={roomId}
            onChange={setRoomId}
            loading={rooms.isLoading}
            options={(rooms.data ?? []).map((r) => ({ value: r.id, label: r.number }))}
          />
        </Form.Item>
        <Form.Item label={t('lf.location')}>
          <Input
            aria-label={t('lf.location')}
            value={location}
            onChange={(e) => setLocation(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('lf.storage')}>
          <Input
            aria-label={t('lf.storage')}
            value={storage}
            onChange={(e) => setStorage(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('lf.photo')}>
          <Upload
            accept="image/jpeg,image/png,image/webp"
            maxCount={1}
            beforeUpload={(f) => {
              setPhoto(f);
              return false;
            }}
            onRemove={() => setPhoto(null)}
          >
            <Button>{t('lf.choosePhoto')}</Button>
          </Upload>
        </Form.Item>
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}

function GuestPicker({
  value,
  onChange,
}: {
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const { t } = useTranslation('operations');
  const [term, setTerm] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(term.trim()), 250);
    return () => clearTimeout(h);
  }, [term]);
  const q = useQuery({
    queryKey: ['guests', 'search', debounced],
    queryFn: () =>
      get<{ items: { id: string; firstName: string; lastName: string }[] }>(
        `/guests${qs({ search: debounced, limit: 8 })}`,
      ),
    enabled: debounced.length >= 2,
  });
  return (
    <Select
      showSearch
      allowClear
      filterOption={false}
      aria-label={t('lf.guest')}
      placeholder={t('lf.guestSearch')}
      value={value}
      onSearch={setTerm}
      onChange={onChange}
      options={(q.data?.items ?? []).map((g) => ({
        value: g.id,
        label: `${g.firstName} ${g.lastName}`,
      }))}
    />
  );
}

function ItemDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { t, i18n } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [returning, setReturning] = useState(false);
  const [disposing, setDisposing] = useState(false);
  const q = useQuery({
    queryKey: opsKeys.foundItem(id),
    queryFn: () => get<FoundItemDetail>(`/lost-found/${id}`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: opsKeys.foundItem(id) });
    void qc.invalidateQueries({ queryKey: opsKeys.found });
  };
  const claim = useMutation({
    mutationFn: () => post(`/lost-found/${id}/claim`, {}),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const item = q.data;
  const open = item?.status === 'FOUND' || item?.status === 'CLAIMED';
  return (
    <Drawer
      open
      width="min(480px, 100vw)"
      title={item?.description ?? t('lf.title')}
      onClose={onClose}
    >
      <QueryState
        loading={q.isLoading}
        error={q.isError}
        errorMessage={q.isError ? toMessage(q.error) : undefined}
        onRetry={() => void q.refetch()}
        empty={!item}
        emptyText={t('lf.empty')}
      >
        {item ? (
          <Flex vertical gap={16}>
            <Descriptions column={1} size="small">
              <Descriptions.Item label={t('lf.statusLabel')}>
                <FoundStatusTag status={item.status} />
              </Descriptions.Item>
              <Descriptions.Item label={t('lf.room')}>
                {item.roomNumber ?? item.location ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('lf.storage')}>
                {item.storageLocation ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('lf.foundAt')}>
                {fmtDateTime(item.foundAt, i18n.language)}
              </Descriptions.Item>
              <Descriptions.Item label={t('lf.disposalDue')}>
                {item.disposalDueAt ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('lf.guest')}>
                {item.guestId ? (
                  <Link to={`/guests?id=${item.guestId}`}>{item.guestName ?? item.guestId}</Link>
                ) : (
                  '—'
                )}
              </Descriptions.Item>
              {item.returnedTo ? (
                <Descriptions.Item label={t('lf.returnedTo')}>{item.returnedTo}</Descriptions.Item>
              ) : null}
              {item.disposalKind ? (
                <Descriptions.Item label={t('lf.disposal')}>
                  {t(`lf.disposalKind.${item.disposalKind}`)}
                </Descriptions.Item>
              ) : null}
            </Descriptions>
            {item.photos.length ? (
              <Image.PreviewGroup>
                <Space wrap>
                  {item.photos.map((p) => (
                    <Image key={p.fileId} src={p.url} width={96} alt={item.description} />
                  ))}
                </Space>
              </Image.PreviewGroup>
            ) : null}
            {open && can('lost_found.manage') ? (
              <Space wrap>
                {item.status === 'FOUND' ? (
                  <Button onClick={() => claim.mutate()} loading={claim.isPending}>
                    {t('lf.actions.claim')}
                  </Button>
                ) : null}
                <Button type="primary" onClick={() => setReturning(true)}>
                  {t('lf.actions.return')}
                </Button>
                <Button danger onClick={() => setDisposing(true)}>
                  {t('lf.actions.dispose')}
                </Button>
              </Space>
            ) : null}
            <div>
              <strong>{t('lf.journal')}</strong>
              <Timeline
                style={{ marginTop: 12 }}
                items={item.journal.map((j) => ({
                  children: (
                    <Space direction="vertical" size={0}>
                      <span>{t(`lf.action.${j.action}`, { defaultValue: j.action })}</span>
                      <small>
                        {new Date(j.at).toLocaleString(i18n.language)}
                        {j.userName ? ` · ${j.userName}` : ''}
                      </small>
                      {j.note ? <small>{j.note}</small> : null}
                    </Space>
                  ),
                }))}
              />
            </div>
          </Flex>
        ) : null}
      </QueryState>
      {returning ? (
        <ReturnModal
          id={id}
          defaultGuestId={item?.guestId ?? undefined}
          onClose={() => setReturning(false)}
          onDone={() => {
            setReturning(false);
            refresh();
          }}
        />
      ) : null}
      {disposing && item ? (
        <DisposeModal
          item={item}
          onClose={() => setDisposing(false)}
          onDone={() => {
            setDisposing(false);
            refresh();
          }}
        />
      ) : null}
    </Drawer>
  );
}

function ReturnModal({
  id,
  defaultGuestId,
  onClose,
  onDone,
}: {
  id: string;
  defaultGuestId: string | undefined;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const [returnedTo, setReturnedTo] = useState('');
  const [guestId, setGuestId] = useState<string | undefined>(defaultGuestId);
  const run = useMutation({
    mutationFn: () =>
      post(`/lost-found/${id}/return`, {
        returnedTo: returnedTo.trim(),
        ...(guestId ? { guestId } : {}),
      }),
    onSuccess: () => {
      void message.success(t('lf.returned'));
      onDone();
    },
  });
  return (
    <Modal
      open
      title={t('lf.returnTitle')}
      onCancel={onClose}
      okText={t('lf.actions.return')}
      cancelText={t('close')}
      okButtonProps={{ disabled: returnedTo.trim().length < 2, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('lf.returnedTo')} required extra={t('lf.returnedToHelp')}>
          <Input
            aria-label={t('lf.returnedTo')}
            value={returnedTo}
            onChange={(e) => setReturnedTo(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('lf.guest')} extra={t('lf.guestHelp')}>
          <GuestPicker value={guestId} onChange={setGuestId} />
        </Form.Item>
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}

function DisposeModal({
  item,
  onClose,
  onDone,
}: {
  item: FoundItemDetail;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const [kind, setKind] = useState<'DESTROYED' | 'DONATED'>('DONATED');
  const early = !item.dueForDisposal;
  const run = useMutation({
    mutationFn: () => post(`/lost-found/${item.id}/dispose`, { kind, early }),
    onSuccess: () => {
      void message.success(t('lf.disposed'));
      onDone();
    },
  });
  return (
    <Modal
      open
      title={t('lf.disposeTitle')}
      onCancel={onClose}
      okText={t('lf.actions.dispose')}
      cancelText={t('close')}
      okButtonProps={{ danger: true, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Flex vertical gap={12}>
        {early ? (
          <Alert
            type="warning"
            showIcon
            message={t('lf.earlyWarning', { date: item.disposalDueAt ?? '—' })}
          />
        ) : null}
        <Radio.Group
          value={kind}
          onChange={(e) => setKind(e.target.value as 'DESTROYED' | 'DONATED')}
          options={[
            { value: 'DONATED', label: t('lf.disposalKind.DONATED') },
            { value: 'DESTROYED', label: t('lf.disposalKind.DESTROYED') },
          ]}
        />
        {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
      </Flex>
    </Modal>
  );
}
