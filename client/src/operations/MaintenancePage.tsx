import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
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
  InputNumber,
  List,
  Modal,
  Popconfirm,
  Radio,
  Select,
  Space,
  Switch,
  Table,
  Tabs,
  Tag,
  Typography,
  Upload,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { apiClient } from '../auth/session';
import { useCan } from '../auth/useCan';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { useRealtimeEvents } from '../reservations/realtime';
import {
  PRIORITIES,
  REQUEST_STATUSES,
  formatXof,
  get,
  opsKeys,
  post,
  patch,
  qs,
  reservationsToMove,
  todayLocal,
  useOpsError,
} from './api';
import type {
  Agent,
  Asset,
  MaintenanceRequest,
  Outage,
  Page,
  Part,
  PreventivePlan,
  Priority,
  RequestDetail,
  RequestStatus,
  WorkOrder,
} from './api';
import { NoProperty, PriorityTag, QueryState, fmtDateTime, useRooms } from './common';

const MT_EVENTS = [
  'maintenance.urgent',
  'maintenance.request_created',
  'maintenance.request_updated',
  'maintenance.work_order_updated',
];

/** Allowed next statuses of a request (mirrors the server state machine). */
const NEXT_STATUS: Record<RequestStatus, RequestStatus[]> = {
  OPEN: ['ASSIGNED', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  ASSIGNED: ['OPEN', 'IN_PROGRESS', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  IN_PROGRESS: ['ASSIGNED', 'ON_HOLD', 'RESOLVED', 'CANCELLED'],
  ON_HOLD: ['OPEN', 'ASSIGNED', 'IN_PROGRESS', 'RESOLVED', 'CANCELLED'],
  RESOLVED: ['CLOSED', 'IN_PROGRESS'],
  CLOSED: [],
  CANCELLED: [],
};

export function RequestStatusTag({ status }: { status: string }) {
  const { t } = useTranslation('operations');
  const color =
    status === 'RESOLVED' || status === 'CLOSED'
      ? 'green'
      : status === 'IN_PROGRESS'
        ? 'gold'
        : status === 'CANCELLED'
          ? 'default'
          : status === 'ON_HOLD'
            ? 'purple'
            : 'blue';
  return <Tag color={color}>{t(`mt.status.${status}`)}</Tag>;
}

function useRefreshOnMtEvents(propertyId: string | null) {
  const qc = useQueryClient();
  const { message } = AntApp.useApp();
  const { t } = useTranslation('operations');
  useRealtimeEvents(MT_EVENTS, (type, payload) => {
    if (payload['propertyId'] && payload['propertyId'] !== propertyId) return;
    void qc.invalidateQueries({ queryKey: opsKeys.requests });
    void qc.invalidateQueries({ queryKey: opsKeys.workOrders });
    if (type === 'maintenance.urgent')
      void message.warning(
        t('mt.urgentAlert', {
          title: String(payload['title'] ?? ''),
          room: String(payload['roomNumber'] ?? '—'),
        }),
        8,
      );
  });
}

/** Maintenance (OP-80…OP-83): requests, work orders, outages, preventive plans. */
export function MaintenancePage() {
  const { t } = useTranslation('operations');
  const { has } = useCan();
  const { propertyId } = useActiveProperty();
  useRefreshOnMtEvents(propertyId);
  const items = [
    {
      key: 'requests',
      label: t('mt.tabs.requests'),
      children: <RequestsTab propertyId={propertyId} />,
    },
    {
      key: 'workOrders',
      label: t('mt.tabs.workOrders'),
      children: <WorkOrdersTab propertyId={propertyId} />,
    },
    {
      key: 'outages',
      label: t('mt.tabs.outages'),
      children: <OutagesTab propertyId={propertyId} />,
    },
    ...(has('maintenance.preventive')
      ? [
          {
            key: 'preventive',
            label: t('mt.tabs.preventive'),
            children: <PreventiveTab propertyId={propertyId} />,
          },
        ]
      : []),
  ];
  return (
    <>
      <PageHeader title={t('mt.title')} subtitle={t('mt.subtitle')} />
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <PropertySelect />
      </Flex>
      {propertyId ? <Tabs items={items} /> : <NoProperty />}
    </>
  );
}

// ───────────────────────────── requests ─────────────────────────────

function useTechnicians(propertyId: string | null, enabled: boolean) {
  return useQuery({
    queryKey: [...opsKeys.technicians, propertyId],
    queryFn: () => get<{ items: Agent[] }>(`/maintenance/technicians${qs({ propertyId })}`),
    enabled: !!propertyId && enabled,
  });
}

function RequestsTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('operations');
  const toMessage = useOpsError();
  const { can } = useCan();
  const [scope, setScope] = useState<'open' | 'closed' | 'all'>('open');
  const [priority, setPriority] = useState<Priority>();
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);

  const list = useQuery({
    queryKey: [...opsKeys.requests, propertyId, scope, priority],
    queryFn: () =>
      get<Page<MaintenanceRequest>>(
        `/maintenance/requests${qs({ propertyId, scope, priority, limit: 200 })}`,
      ),
    enabled: !!propertyId,
  });

  return (
    <>
      <Flex gap={12} wrap justify="space-between" style={{ marginBottom: 12 }}>
        <Flex gap={12} wrap>
          <Select
            aria-label={t('mt.scope')}
            value={scope}
            onChange={setScope}
            style={{ minWidth: 150 }}
            options={(['open', 'closed', 'all'] as const).map((s) => ({
              value: s,
              label: t(`mt.scopes.${s}`),
            }))}
          />
          <Select<Priority>
            allowClear
            aria-label={t('priorityLabel')}
            placeholder={t('priorityLabel')}
            value={priority}
            onChange={setPriority}
            style={{ minWidth: 150 }}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
          />
        </Flex>
        {can('maintenance.create') ? (
          <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
            {t('mt.newRequest')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={(list.data?.items.length ?? 0) === 0}
        emptyText={t('mt.emptyRequests')}
      >
        <Table<MaintenanceRequest>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={list.data?.items ?? []}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('priorityLabel'),
              key: 'priority',
              render: (_: unknown, r) => <PriorityTag priority={r.priority} />,
            },
            {
              title: t('mt.fields.title'),
              key: 'title',
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  <strong>{r.title}</strong>
                  {r.source !== 'STAFF' ? <Tag>{t(`mt.source.${r.source}`)}</Tag> : null}
                </Space>
              ),
            },
            {
              title: t('mt.target'),
              key: 'target',
              render: (_: unknown, r) =>
                [r.roomNumber && t('mt.roomN', { n: r.roomNumber }), r.assetName, r.location]
                  .filter(Boolean)
                  .join(' · ') || '—',
            },
            {
              title: t('mt.statusLabel'),
              key: 'status',
              render: (_: unknown, r) => <RequestStatusTag status={r.status} />,
            },
            {
              title: t('mt.assignee'),
              key: 'assignee',
              render: (_: unknown, r) => r.assignedToName ?? '—',
            },
            {
              title: t('mt.due'),
              key: 'due',
              render: (_: unknown, r) => (
                <span style={r.overdue ? { color: 'var(--ant-color-error, #cf1322)' } : undefined}>
                  {fmtDateTime(r.dueAt, i18n.language)}
                  {r.overdue ? ` · ${t('mt.overdue')}` : ''}
                </span>
              ),
            },
            {
              title: t('actions'),
              key: 'actions',
              render: (_: unknown, r) => (
                <Button size="small" onClick={() => setOpenId(r.id)}>
                  {t('mt.open')}
                </Button>
              ),
            },
          ]}
        />
      </QueryState>
      {creating && propertyId ? (
        <RequestModal propertyId={propertyId} onClose={() => setCreating(false)} />
      ) : null}
      {openId && propertyId ? (
        <RequestDrawer id={openId} propertyId={propertyId} onClose={() => setOpenId(null)} />
      ) : null}
    </>
  );
}

function RequestModal({ propertyId, onClose }: { propertyId: string; onClose: () => void }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const qc = useQueryClient();
  const rooms = useRooms(propertyId);
  const assets = useQuery({
    queryKey: [...opsKeys.assets, propertyId],
    queryFn: () => get<{ items: Asset[] }>(`/maintenance/assets${qs({ propertyId })}`),
  });
  const [target, setTarget] = useState<'room' | 'asset' | 'zone'>('room');
  const [roomId, setRoomId] = useState<string>();
  const [assetId, setAssetId] = useState<string>();
  const [location, setLocation] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('NORMAL');
  const [photo, setPhoto] = useState<File | null>(null);
  const targetOk =
    (target === 'room' && roomId) ||
    (target === 'asset' && assetId) ||
    (target === 'zone' && location.trim());
  const run = useMutation({
    mutationFn: async () => {
      const r = await post<MaintenanceRequest>('/maintenance/requests', {
        propertyId,
        title: title.trim(),
        priority,
        ...(description.trim() ? { description: description.trim() } : {}),
        ...(target === 'room' ? { roomId } : {}),
        ...(target === 'asset' ? { assetId } : {}),
        ...(target === 'zone' ? { location: location.trim() } : {}),
      });
      if (photo) {
        const fd = new FormData();
        fd.append('file', photo);
        await post(`/maintenance/requests/${r.id}/photos`, fd);
      }
      return r;
    },
    onSuccess: () => {
      void message.success(t('mt.created'));
      void qc.invalidateQueries({ queryKey: opsKeys.requests });
      onClose();
    },
  });
  return (
    <Modal
      open
      title={t('mt.newRequest')}
      onCancel={onClose}
      okText={t('mt.create')}
      cancelText={t('close')}
      okButtonProps={{ disabled: title.trim().length < 2 || !targetOk, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('mt.target')}>
          <Radio.Group
            value={target}
            onChange={(e) => setTarget(e.target.value as 'room' | 'asset' | 'zone')}
            optionType="button"
            options={[
              { value: 'room', label: t('mt.targets.room') },
              { value: 'asset', label: t('mt.targets.asset') },
              { value: 'zone', label: t('mt.targets.zone') },
            ]}
          />
        </Form.Item>
        {target === 'room' ? (
          <Form.Item label={t('mt.targets.room')} required>
            <Select
              showSearch
              optionFilterProp="label"
              aria-label={t('mt.targets.room')}
              value={roomId}
              onChange={setRoomId}
              loading={rooms.isLoading}
              options={(rooms.data ?? []).map((r) => ({ value: r.id, label: r.number }))}
            />
          </Form.Item>
        ) : null}
        {target === 'asset' ? (
          <Form.Item label={t('mt.targets.asset')} required>
            <Select
              showSearch
              optionFilterProp="label"
              aria-label={t('mt.targets.asset')}
              value={assetId}
              onChange={setAssetId}
              loading={assets.isLoading}
              options={(assets.data?.items ?? []).map((a) => ({ value: a.id, label: a.name }))}
            />
          </Form.Item>
        ) : null}
        {target === 'zone' ? (
          <Form.Item label={t('mt.targets.zone')} required>
            <Input
              aria-label={t('mt.targets.zone')}
              value={location}
              onChange={(e) => setLocation(e.target.value)}
            />
          </Form.Item>
        ) : null}
        <Form.Item label={t('mt.fields.title')} required>
          <Input
            aria-label={t('mt.fields.title')}
            value={title}
            maxLength={200}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('priorityLabel')}>
          <Select<Priority>
            aria-label={t('priorityLabel')}
            value={priority}
            onChange={setPriority}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
          />
        </Form.Item>
        <Form.Item label={t('mt.fields.description')}>
          <Input.TextArea
            rows={3}
            aria-label={t('mt.fields.description')}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Form.Item>
        <Form.Item label={t('mt.photo')}>
          <Upload
            accept="image/jpeg,image/png,image/webp"
            maxCount={1}
            beforeUpload={(f) => {
              setPhoto(f);
              return false;
            }}
            onRemove={() => setPhoto(null)}
          >
            <Button>{t('mt.choosePhoto')}</Button>
          </Upload>
        </Form.Item>
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}

function RequestDrawer({
  id,
  propertyId,
  onClose,
}: {
  id: string;
  propertyId: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [completing, setCompleting] = useState<WorkOrder | null>(null);
  const [outage, setOutage] = useState(false);
  const techs = useTechnicians(propertyId, can('maintenance.assign'));
  const q = useQuery({
    queryKey: opsKeys.request(id),
    queryFn: () => get<RequestDetail>(`/maintenance/requests/${id}`),
  });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: opsKeys.request(id) });
    void qc.invalidateQueries({ queryKey: opsKeys.requests });
    void qc.invalidateQueries({ queryKey: opsKeys.workOrders });
  };
  const fail = (e: unknown) => void message.error(toMessage(e));
  const setStatus = useMutation({
    mutationFn: (status: RequestStatus) => patch(`/maintenance/requests/${id}`, { status }),
    onSuccess: refresh,
    onError: fail,
  });
  const assign = useMutation({
    mutationFn: (assignedToId: string | null) =>
      post(`/maintenance/requests/${id}/assign`, { assignedToId }),
    onSuccess: refresh,
    onError: fail,
  });
  const addWo = useMutation({
    mutationFn: () => post(`/maintenance/requests/${id}/work-orders`, {}),
    onSuccess: refresh,
    onError: fail,
  });
  const start = useMutation({
    mutationFn: (woId: string) => post(`/maintenance/work-orders/${woId}/start`),
    onSuccess: refresh,
    onError: fail,
  });
  const cancelWo = useMutation({
    mutationFn: (woId: string) => post(`/maintenance/work-orders/${woId}/cancel`),
    onSuccess: refresh,
    onError: fail,
  });
  const upload = useMutation({
    mutationFn: async (file: File) => {
      const fd = new FormData();
      fd.append('file', file);
      return post(`/maintenance/requests/${id}/photos`, fd);
    },
    onSuccess: refresh,
    onError: fail,
  });
  const r = q.data;
  const closed = r ? ['RESOLVED', 'CLOSED', 'CANCELLED'].includes(r.status) : true;

  return (
    <Drawer open width="min(560px, 100vw)" title={r?.title ?? t('mt.title')} onClose={onClose}>
      <QueryState
        loading={q.isLoading}
        error={q.isError}
        errorMessage={q.isError ? toMessage(q.error) : undefined}
        onRetry={() => void q.refetch()}
        empty={!r}
        emptyText={t('mt.emptyRequests')}
      >
        {r ? (
          <Flex vertical gap={16}>
            <Descriptions column={1} size="small">
              <Descriptions.Item label={t('priorityLabel')}>
                <PriorityTag priority={r.priority} />
              </Descriptions.Item>
              <Descriptions.Item label={t('mt.statusLabel')}>
                <RequestStatusTag status={r.status} />
              </Descriptions.Item>
              <Descriptions.Item label={t('mt.target')}>
                {[r.roomNumber && t('mt.roomN', { n: r.roomNumber }), r.assetName, r.location]
                  .filter(Boolean)
                  .join(' · ') || '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('mt.fields.description')}>
                {r.description ?? '—'}
              </Descriptions.Item>
              <Descriptions.Item label={t('mt.assignee')}>
                {r.assignedToName ?? '—'}
              </Descriptions.Item>
            </Descriptions>
            {can('maintenance.update') && NEXT_STATUS[r.status].length ? (
              <Select<RequestStatus>
                aria-label={t('mt.changeStatus')}
                placeholder={t('mt.changeStatus')}
                value={undefined}
                onChange={(s) => setStatus.mutate(s)}
                options={NEXT_STATUS[r.status]
                  .filter((s) => REQUEST_STATUSES.includes(s))
                  .map((s) => ({
                    value: s,
                    label: t(`mt.status.${s}`),
                  }))}
              />
            ) : null}
            {can('maintenance.assign') && !closed ? (
              <Select
                allowClear
                aria-label={t('mt.assign')}
                placeholder={t('mt.assign')}
                value={r.assignedToId ?? undefined}
                loading={techs.isLoading}
                options={(techs.data?.items ?? []).map((a) => ({ value: a.id, label: a.name }))}
                onChange={(v: string | undefined) => assign.mutate(v ?? null)}
              />
            ) : null}

            <div>
              <Flex justify="space-between" align="center">
                <strong>{t('mt.workOrders')}</strong>
                {can('maintenance.assign') && !closed ? (
                  <Button size="small" onClick={() => addWo.mutate()} loading={addWo.isPending}>
                    {t('mt.addWorkOrder')}
                  </Button>
                ) : null}
              </Flex>
              <List
                locale={{ emptyText: t('mt.noWorkOrders') }}
                dataSource={r.workOrders}
                renderItem={(w) => (
                  <List.Item
                    actions={[
                      ...(w.status === 'OPEN' && can('maintenance.update')
                        ? [
                            <Button key="s" size="small" onClick={() => start.mutate(w.id)}>
                              {t('mt.wo.start')}
                            </Button>,
                          ]
                        : []),
                      ...((w.status === 'OPEN' || w.status === 'IN_PROGRESS') &&
                      can('maintenance.update')
                        ? [
                            <Button
                              key="c"
                              size="small"
                              type="primary"
                              onClick={() => setCompleting(w)}
                            >
                              {t('mt.wo.complete')}
                            </Button>,
                            <Popconfirm
                              key="x"
                              title={t('mt.wo.cancelConfirm')}
                              onConfirm={() => cancelWo.mutate(w.id)}
                            >
                              <Button size="small" danger>
                                {t('mt.wo.cancel')}
                              </Button>
                            </Popconfirm>,
                          ]
                        : []),
                    ]}
                  >
                    <Space direction="vertical" size={0}>
                      <span>
                        <Tag>{t(`mt.wo.status.${w.status}`)}</Tag>{' '}
                        {w.assignedToName ?? t('mt.unassigned')}
                      </span>
                      {w.status === 'DONE' ? (
                        <small>
                          {t('mt.wo.summary', {
                            minutes: w.laborMinutes ?? 0,
                            cost: formatXof(w.partsCost),
                          })}
                        </small>
                      ) : null}
                    </Space>
                  </List.Item>
                )}
              />
            </div>

            <div>
              <strong>{t('mt.photos')}</strong>
              <div style={{ marginTop: 8 }}>
                {r.photos.length ? (
                  <Image.PreviewGroup>
                    <Space wrap>
                      {r.photos.map((p) => (
                        <Image key={p.fileId} src={p.url} width={88} alt={r.title} />
                      ))}
                    </Space>
                  </Image.PreviewGroup>
                ) : (
                  <Typography.Text type="secondary">{t('mt.noPhotos')}</Typography.Text>
                )}
              </div>
              {can('maintenance.create') ? (
                <Upload
                  accept="image/jpeg,image/png,image/webp"
                  showUploadList={false}
                  beforeUpload={(f) => {
                    upload.mutate(f);
                    return false;
                  }}
                >
                  <Button size="small" style={{ marginTop: 8 }} loading={upload.isPending}>
                    {t('mt.addPhoto')}
                  </Button>
                </Upload>
              ) : null}
            </div>
            {r.roomId && can('maintenance.update') && !closed ? (
              <Button danger onClick={() => setOutage(true)}>
                {t('mt.putOutOfService')}
              </Button>
            ) : null}
          </Flex>
        ) : null}
      </QueryState>
      {completing ? (
        <CompleteModal
          wo={completing}
          onClose={() => setCompleting(null)}
          onDone={() => {
            setCompleting(null);
            refresh();
          }}
        />
      ) : null}
      {outage && r?.roomId ? (
        <OutageModal
          propertyId={propertyId}
          roomId={r.roomId}
          requestId={r.id}
          title={r.title}
          onClose={() => setOutage(false)}
        />
      ) : null}
    </Drawer>
  );
}

function CompleteModal({
  wo,
  onClose,
  onDone,
}: {
  wo: WorkOrder;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const [minutes, setMinutes] = useState<number>(wo.laborMinutes ?? 30);
  const [parts, setParts] = useState<Part[]>(wo.parts);
  const [resolution, setResolution] = useState(wo.resolution ?? '');
  const total = parts.reduce((s, p) => s + p.quantity * p.unitCost, 0);
  const run = useMutation({
    mutationFn: () =>
      post(`/maintenance/work-orders/${wo.id}/complete`, {
        laborMinutes: minutes,
        parts: parts.filter((p) => p.label.trim()),
        ...(resolution.trim() ? { resolution: resolution.trim() } : {}),
      }),
    onSuccess: () => {
      void message.success(t('mt.wo.completed'));
      onDone();
    },
  });
  const setPart = (i: number, patchPart: Partial<Part>) =>
    setParts((cur) => cur.map((p, j) => (j === i ? { ...p, ...patchPart } : p)));
  return (
    <Modal
      open
      width={640}
      title={t('mt.wo.completeTitle')}
      onCancel={onClose}
      okText={t('mt.wo.complete')}
      cancelText={t('close')}
      okButtonProps={{ loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('mt.wo.labor')}>
          <InputNumber
            min={0}
            step={5}
            aria-label={t('mt.wo.labor')}
            value={minutes}
            onChange={(v) => setMinutes(Math.round(v ?? 0))}
          />
        </Form.Item>
        <Form.Item label={t('mt.wo.parts')}>
          <Flex vertical gap={8}>
            {parts.map((p, i) => (
              <Flex key={i} gap={8} wrap>
                <Input
                  style={{ flex: '2 1 160px' }}
                  aria-label={t('mt.wo.partLabel')}
                  placeholder={t('mt.wo.partLabel')}
                  value={p.label}
                  onChange={(e) => setPart(i, { label: e.target.value })}
                />
                <InputNumber
                  min={1}
                  precision={0}
                  aria-label={t('mt.wo.partQty')}
                  value={p.quantity}
                  onChange={(v) => setPart(i, { quantity: Math.max(1, Math.round(v ?? 1)) })}
                />
                <InputNumber
                  min={0}
                  precision={0}
                  aria-label={t('mt.wo.partCost')}
                  addonAfter="XOF"
                  value={p.unitCost}
                  onChange={(v) => setPart(i, { unitCost: Math.round(v ?? 0) })}
                />
                <Button
                  icon={<DeleteOutlined />}
                  aria-label={t('mt.wo.removePart')}
                  onClick={() => setParts((cur) => cur.filter((_, j) => j !== i))}
                />
              </Flex>
            ))}
            <Button
              size="small"
              icon={<PlusOutlined />}
              onClick={() => setParts((cur) => [...cur, { label: '', quantity: 1, unitCost: 0 }])}
            >
              {t('mt.wo.addPart')}
            </Button>
            <Typography.Text strong>
              {t('mt.wo.partsTotal', { total: formatXof(total) })}
            </Typography.Text>
          </Flex>
        </Form.Item>
        <Form.Item label={t('mt.wo.resolution')}>
          <Input.TextArea
            rows={2}
            aria-label={t('mt.wo.resolution')}
            value={resolution}
            onChange={(e) => setResolution(e.target.value)}
          />
        </Form.Item>
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}

// ───────────────────────────── work orders ─────────────────────────────

function WorkOrdersTab({ propertyId }: { propertyId: string | null }) {
  const { t, i18n } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>();
  const [mine, setMine] = useState(false);
  const [completing, setCompleting] = useState<WorkOrder | null>(null);
  const list = useQuery({
    queryKey: [...opsKeys.workOrders, propertyId, status, mine],
    queryFn: () =>
      get<Page<WorkOrder>>(
        `/maintenance/work-orders${qs({ propertyId, status, mine: mine ? 'true' : undefined, limit: 200 })}`,
      ),
    enabled: !!propertyId,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: opsKeys.workOrders });
  const start = useMutation({
    mutationFn: (id: string) => post(`/maintenance/work-orders/${id}/start`),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <>
      <Flex gap={12} wrap align="center" style={{ marginBottom: 12 }}>
        <Select
          allowClear
          aria-label={t('mt.statusLabel')}
          placeholder={t('mt.statusLabel')}
          value={status}
          onChange={setStatus}
          style={{ minWidth: 160 }}
          options={['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED'].map((s) => ({
            value: s,
            label: t(`mt.wo.status.${s}`),
          }))}
        />
        <label>
          <Space>
            <Switch checked={mine} onChange={setMine} aria-label={t('mt.mine')} />
            {t('mt.mine')}
          </Space>
        </label>
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={(list.data?.items.length ?? 0) === 0}
        emptyText={t('mt.emptyWorkOrders')}
      >
        <Table<WorkOrder>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={list.data?.items ?? []}
          scroll={{ x: 'max-content' }}
          columns={[
            {
              title: t('priorityLabel'),
              key: 'p',
              render: (_: unknown, w) => <PriorityTag priority={w.priority} />,
            },
            {
              title: t('mt.fields.title'),
              key: 't',
              render: (_: unknown, w) =>
                `${w.requestTitle}${w.roomNumber ? ` (${w.roomNumber})` : ''}`,
            },
            {
              title: t('mt.statusLabel'),
              key: 's',
              render: (_: unknown, w) => <Tag>{t(`mt.wo.status.${w.status}`)}</Tag>,
            },
            {
              title: t('mt.assignee'),
              key: 'a',
              render: (_: unknown, w) => w.assignedToName ?? '—',
            },
            {
              title: t('mt.due'),
              key: 'd',
              render: (_: unknown, w) => (
                <span style={w.overdue ? { color: 'var(--ant-color-error, #cf1322)' } : undefined}>
                  {fmtDateTime(w.dueAt, i18n.language)}
                </span>
              ),
            },
            {
              title: t('mt.wo.cost'),
              key: 'c',
              render: (_: unknown, w) =>
                w.status === 'DONE' ? formatXof(w.partsCost, i18n.language) : '—',
            },
            {
              title: t('actions'),
              key: 'x',
              render: (_: unknown, w) =>
                can('maintenance.update') ? (
                  <Space>
                    {w.status === 'OPEN' ? (
                      <Button size="small" onClick={() => start.mutate(w.id)}>
                        {t('mt.wo.start')}
                      </Button>
                    ) : null}
                    {w.status === 'OPEN' || w.status === 'IN_PROGRESS' ? (
                      <Button size="small" type="primary" onClick={() => setCompleting(w)}>
                        {t('mt.wo.complete')}
                      </Button>
                    ) : null}
                  </Space>
                ) : null,
            },
          ]}
        />
      </QueryState>
      {completing ? (
        <CompleteModal
          wo={completing}
          onClose={() => setCompleting(null)}
          onDone={() => {
            setCompleting(null);
            refresh();
          }}
        />
      ) : null}
    </>
  );
}

// ───────────────────────────── outages ─────────────────────────────

/** Takes a room out of service; a 409 lists the reservations to move first. */
export function OutageModal({
  propertyId,
  roomId: presetRoom,
  requestId,
  title: presetTitle,
  onClose,
}: {
  propertyId: string;
  roomId?: string;
  requestId?: string;
  title?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const qc = useQueryClient();
  const rooms = useRooms(propertyId);
  const [roomId, setRoomId] = useState<string | undefined>(presetRoom);
  const [from, setFrom] = useState(todayLocal());
  const [to, setTo] = useState('');
  const [reason, setReason] = useState<'MAINTENANCE' | 'OUT_OF_SERVICE'>('OUT_OF_SERVICE');
  const [title, setTitle] = useState(presetTitle ?? '');
  const [priority, setPriority] = useState<Priority>('HIGH');
  const run = useMutation({
    mutationFn: () =>
      post(`/maintenance/rooms/${roomId}/out-of-service`, {
        fromDate: from,
        toDate: to,
        reason,
        priority,
        ...(requestId ? { requestId } : { title: title.trim() }),
      }),
    onSuccess: () => {
      void message.success(t('mt.outageCreated'));
      void qc.invalidateQueries({ queryKey: opsKeys.outages });
      void qc.invalidateQueries({ queryKey: opsKeys.requests });
      void qc.invalidateQueries({ queryKey: opsKeys.board });
      onClose();
    },
  });
  const toMove = reservationsToMove(run.error);
  const ready =
    !!roomId && !!from && !!to && to > from && (!!requestId || title.trim().length >= 2);
  return (
    <Modal
      open
      title={t('mt.outageTitle')}
      onCancel={onClose}
      okText={t('mt.outageConfirm')}
      cancelText={t('close')}
      okButtonProps={{ disabled: !ready, loading: run.isPending, danger: true }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('mt.targets.room')} required>
          <Select
            showSearch
            optionFilterProp="label"
            aria-label={t('mt.targets.room')}
            value={roomId}
            disabled={!!presetRoom}
            onChange={setRoomId}
            loading={rooms.isLoading}
            options={(rooms.data ?? []).map((r) => ({ value: r.id, label: r.number }))}
          />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item label={t('mt.from')} required>
            <Input
              type="date"
              aria-label={t('mt.from')}
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </Form.Item>
          <Form.Item label={t('mt.to')} required extra={t('mt.toHelp')}>
            <Input
              type="date"
              aria-label={t('mt.to')}
              value={to}
              onChange={(e) => setTo(e.target.value)}
            />
          </Form.Item>
        </Flex>
        <Form.Item label={t('mt.reason')}>
          <Radio.Group
            value={reason}
            onChange={(e) => setReason(e.target.value as typeof reason)}
            options={[
              { value: 'OUT_OF_SERVICE', label: t('mt.reasons.OUT_OF_SERVICE') },
              { value: 'MAINTENANCE', label: t('mt.reasons.MAINTENANCE') },
            ]}
          />
        </Form.Item>
        {!requestId ? (
          <Form.Item label={t('mt.fields.title')} required>
            <Input
              aria-label={t('mt.fields.title')}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
          </Form.Item>
        ) : null}
        <Form.Item label={t('priorityLabel')}>
          <Select<Priority>
            aria-label={t('priorityLabel')}
            value={priority}
            onChange={setPriority}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
          />
        </Form.Item>
      </Form>
      {run.error ? (
        <Alert
          type="error"
          showIcon
          message={
            toMove.length ? t('mt.moveFirst', { count: toMove.length }) : toMessage(run.error)
          }
          description={
            toMove.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }} aria-label={t('mt.reservationsToMove')}>
                {toMove.map((r) => (
                  <li key={r.reservationRoomId}>
                    {r.number} · {r.arrival} → {r.departure}
                    {r.guestName ? ` · ${r.guestName}` : ''}
                  </li>
                ))}
              </ul>
            ) : null
          }
        />
      ) : null}
    </Modal>
  );
}

function OutagesTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: [...opsKeys.outages, propertyId],
    queryFn: () => get<{ items: Outage[] }>(`/maintenance/out-of-service${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const back = useMutation({
    mutationFn: (id: string) =>
      post(`/maintenance/out-of-service/${id}/return`, { resolveRequest: true }),
    onSuccess: () => {
      void message.success(t('mt.backInService'));
      void qc.invalidateQueries({ queryKey: opsKeys.outages });
      void qc.invalidateQueries({ queryKey: opsKeys.board });
      void qc.invalidateQueries({ queryKey: opsKeys.requests });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <>
      <Flex justify="space-between" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">{t('mt.outagesHelp')}</Typography.Text>
        {can('maintenance.update') ? (
          <Button danger onClick={() => setCreating(true)}>
            {t('mt.putOutOfService')}
          </Button>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={(list.data?.items.length ?? 0) === 0}
        emptyText={t('mt.emptyOutages')}
      >
        <Table<Outage>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={list.data?.items ?? []}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('mt.targets.room'), dataIndex: 'roomNumber' },
            { title: t('mt.from'), dataIndex: 'fromDate' },
            { title: t('mt.to'), dataIndex: 'toDate' },
            {
              title: t('mt.reason'),
              key: 'r',
              render: (_: unknown, o) => t(`mt.reasons.${o.reason}`),
            },
            {
              title: t('mt.statusLabel'),
              key: 'a',
              render: (_: unknown, o) => (
                <Tag color={o.active ? 'red' : 'default'}>
                  {o.active ? t('mt.outageActive') : t('mt.outageUpcoming')}
                </Tag>
              ),
            },
            {
              title: t('actions'),
              key: 'x',
              render: (_: unknown, o) =>
                can('maintenance.update') ? (
                  <Popconfirm title={t('mt.backConfirm')} onConfirm={() => back.mutate(o.id)}>
                    <Button size="small">{t('mt.returnToService')}</Button>
                  </Popconfirm>
                ) : null,
            },
          ]}
        />
      </QueryState>
      {creating && propertyId ? (
        <OutageModal propertyId={propertyId} onClose={() => setCreating(false)} />
      ) : null}
    </>
  );
}

// ───────────────────────────── preventive ─────────────────────────────

const FREQUENCIES = ['DAYS', 'WEEKS', 'MONTHS', 'OCCUPIED_NIGHTS'] as const;

function PreventiveTab({ propertyId }: { propertyId: string | null }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [creating, setCreating] = useState(false);
  const manage = can('maintenance.preventive.manage');
  const list = useQuery({
    queryKey: [...opsKeys.plans, propertyId],
    queryFn: () => get<{ items: PreventivePlan[] }>(`/maintenance/plans${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: opsKeys.plans });
  const toggle = useMutation({
    mutationFn: (p: PreventivePlan) =>
      patch(`/maintenance/plans/${p.id}`, { isActive: !p.isActive }),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const run = useMutation({
    mutationFn: () => post<{ created: number }>('/maintenance/plans/run'),
    onSuccess: (r) => {
      void message.success(t('mt.plans.generated', { count: r.created }));
      refresh();
      void qc.invalidateQueries({ queryKey: opsKeys.requests });
    },
    onError: (e) => void message.error(toMessage(e)),
  });
  const del = useMutation({
    mutationFn: async (id: string) => {
      await apiClient.delete(`/maintenance/plans/${id}`);
    },
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  return (
    <>
      <Flex justify="space-between" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">{t('mt.plans.help')}</Typography.Text>
        {manage ? (
          <Space>
            <Button onClick={() => run.mutate()} loading={run.isPending}>
              {t('mt.plans.runNow')}
            </Button>
            <Button type="primary" icon={<PlusOutlined />} onClick={() => setCreating(true)}>
              {t('mt.plans.new')}
            </Button>
          </Space>
        ) : null}
      </Flex>
      <QueryState
        loading={list.isLoading}
        error={list.isError}
        errorMessage={list.isError ? toMessage(list.error) : undefined}
        onRetry={() => void list.refetch()}
        empty={(list.data?.items.length ?? 0) === 0}
        emptyText={t('mt.plans.empty')}
      >
        <Table<PreventivePlan>
          rowKey="id"
          size="small"
          pagination={false}
          dataSource={list.data?.items ?? []}
          scroll={{ x: 'max-content' }}
          columns={[
            { title: t('mt.fields.title'), dataIndex: 'title' },
            {
              title: t('mt.target'),
              key: 'target',
              render: (_: unknown, p) =>
                [p.roomNumber && t('mt.roomN', { n: p.roomNumber }), p.assetName]
                  .filter(Boolean)
                  .join(' · ') || '—',
            },
            {
              title: t('mt.plans.frequency'),
              key: 'f',
              render: (_: unknown, p) =>
                t(`mt.plans.every.${p.frequencyType}`, { count: p.frequencyValue }),
            },
            {
              title: t('priorityLabel'),
              key: 'p',
              render: (_: unknown, p) => <PriorityTag priority={p.priority} />,
            },
            {
              title: t('mt.plans.nextDue'),
              key: 'n',
              render: (_: unknown, p) => p.nextDueDate ?? '—',
            },
            {
              title: t('mt.plans.active'),
              key: 'a',
              render: (_: unknown, p) => (
                <Switch
                  checked={p.isActive}
                  disabled={!manage}
                  aria-label={t('mt.plans.active')}
                  onChange={() => toggle.mutate(p)}
                />
              ),
            },
            {
              title: t('actions'),
              key: 'x',
              render: (_: unknown, p) =>
                manage ? (
                  <Popconfirm
                    title={t('mt.plans.deleteConfirm')}
                    onConfirm={() => del.mutate(p.id)}
                  >
                    <Button
                      size="small"
                      danger
                      icon={<DeleteOutlined />}
                      aria-label={t('mt.plans.delete')}
                    />
                  </Popconfirm>
                ) : null,
            },
          ]}
        />
      </QueryState>
      {creating && propertyId ? (
        <PlanModal
          propertyId={propertyId}
          onClose={() => setCreating(false)}
          onDone={() => {
            setCreating(false);
            refresh();
          }}
        />
      ) : null}
    </>
  );
}

function PlanModal({
  propertyId,
  onClose,
  onDone,
}: {
  propertyId: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const rooms = useRooms(propertyId);
  const assets = useQuery({
    queryKey: [...opsKeys.assets, propertyId],
    queryFn: () => get<{ items: Asset[] }>(`/maintenance/assets${qs({ propertyId })}`),
  });
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState<'room' | 'asset' | 'none'>('asset');
  const [roomId, setRoomId] = useState<string>();
  const [assetId, setAssetId] = useState<string>();
  const [type, setType] = useState<(typeof FREQUENCIES)[number]>('MONTHS');
  const [value, setValue] = useState(1);
  const [priority, setPriority] = useState<Priority>('NORMAL');
  const [first, setFirst] = useState(todayLocal());
  const needsRoom = type === 'OCCUPIED_NIGHTS';
  const run = useMutation({
    mutationFn: () =>
      post('/maintenance/plans', {
        propertyId,
        title: title.trim(),
        frequencyType: type,
        frequencyValue: value,
        priority,
        ...(needsRoom ? {} : { firstDueDate: first }),
        ...((needsRoom || target === 'room') && roomId ? { roomId } : {}),
        ...(!needsRoom && target === 'asset' && assetId ? { assetId } : {}),
      }),
    onSuccess: () => {
      void message.success(t('mt.plans.created'));
      onDone();
    },
  });
  const ready = title.trim().length >= 2 && value >= 1 && (!needsRoom || !!roomId);
  return (
    <Modal
      open
      title={t('mt.plans.new')}
      onCancel={onClose}
      okText={t('mt.create')}
      cancelText={t('close')}
      okButtonProps={{ disabled: !ready, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
        <Form.Item label={t('mt.fields.title')} required>
          <Input
            aria-label={t('mt.fields.title')}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </Form.Item>
        <Flex gap={12} wrap>
          <Form.Item label={t('mt.plans.frequency')}>
            <Select
              aria-label={t('mt.plans.frequency')}
              value={type}
              onChange={setType}
              style={{ minWidth: 190 }}
              options={FREQUENCIES.map((f) => ({ value: f, label: t(`mt.plans.type.${f}`) }))}
            />
          </Form.Item>
          <Form.Item label={t('mt.plans.every.label')}>
            <InputNumber
              min={1}
              precision={0}
              aria-label={t('mt.plans.every.label')}
              value={value}
              onChange={(v) => setValue(Math.max(1, Math.round(v ?? 1)))}
            />
          </Form.Item>
        </Flex>
        {!needsRoom ? (
          <>
            <Form.Item label={t('mt.target')}>
              <Radio.Group
                value={target}
                onChange={(e) => setTarget(e.target.value as typeof target)}
                optionType="button"
                options={[
                  { value: 'asset', label: t('mt.targets.asset') },
                  { value: 'room', label: t('mt.targets.room') },
                  { value: 'none', label: t('mt.plans.noTarget') },
                ]}
              />
            </Form.Item>
            <Form.Item label={t('mt.plans.firstDue')}>
              <Input
                type="date"
                aria-label={t('mt.plans.firstDue')}
                value={first}
                onChange={(e) => setFirst(e.target.value)}
              />
            </Form.Item>
          </>
        ) : null}
        {needsRoom || target === 'room' ? (
          <Form.Item label={t('mt.targets.room')} required={needsRoom}>
            <Select
              showSearch
              optionFilterProp="label"
              aria-label={t('mt.targets.room')}
              value={roomId}
              onChange={setRoomId}
              options={(rooms.data ?? []).map((r) => ({ value: r.id, label: r.number }))}
            />
          </Form.Item>
        ) : null}
        {!needsRoom && target === 'asset' ? (
          <Form.Item label={t('mt.targets.asset')}>
            <Select
              showSearch
              allowClear
              optionFilterProp="label"
              aria-label={t('mt.targets.asset')}
              value={assetId}
              onChange={setAssetId}
              options={(assets.data?.items ?? []).map((a) => ({ value: a.id, label: a.name }))}
            />
          </Form.Item>
        ) : null}
        <Form.Item label={t('priorityLabel')}>
          <Select<Priority>
            aria-label={t('priorityLabel')}
            value={priority}
            onChange={setPriority}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`priority.${p}`) }))}
          />
        </Form.Item>
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}
