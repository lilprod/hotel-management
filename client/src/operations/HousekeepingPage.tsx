import { ReloadOutlined, ToolOutlined, SearchOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  App as AntApp,
  Button,
  Card,
  Checkbox,
  Drawer,
  Empty,
  Flex,
  Form,
  Input,
  List,
  Modal,
  Progress,
  Select,
  Space,
  Table,
  Tabs,
  Tag,
  Timeline,
  Typography,
} from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';

import { PageHeader } from '@hm/ui';

import { useCan } from '../auth/useCan';
import { ConsumePanel } from '../inventory/MinibarTab';
import { MinibarCountPanel } from '../inventory/MinibarTab';
import { PropertySelect, useActiveProperty } from '../reservations/property';
import { useRealtimeEvents } from '../reservations/realtime';
import { opsKeys, get, post, qs, todayLocal, useOpsError, PRIORITIES } from './api';
import type {
  Agent,
  Board,
  BoardRoom,
  GenerateResult,
  HkHistoryEntry,
  MyRoom,
  MyRooms,
  Plan,
  PlanTask,
  Priority,
} from './api';
import { HkStatusTag, NoProperty, PriorityTag, QueryState } from './common';
import { DeclareFoundModal } from './LostFoundPage';
import { DateInput } from '../components/DateInput';

const HK_EVENTS = ['housekeeping.room_status_changed', 'housekeeping.plan_changed'];

/** Housekeeping (OP-84): board, plan of the day, agent mobile view. */
export function HousekeepingPage() {
  const { t } = useTranslation('operations');
  const { can, has } = useCan();
  const { propertyId } = useActiveProperty();
  const stock = has('inventory') && can('inventory.consume');
  const [date, setDate] = useState(todayLocal());
  const supervisor = can('housekeeping.assign') || can('housekeeping.inspect');
  const [tab, setTab] = useState<string>(
    supervisor || !can('housekeeping.update') ? 'board' : 'mine',
  );

  const items = [
    {
      key: 'board',
      label: t('hk.tabs.board'),
      children: <BoardTab propertyId={propertyId} date={date} />,
    },
    ...(can('housekeeping.assign')
      ? [
          {
            key: 'plan',
            label: t('hk.tabs.plan'),
            children: <PlanTab propertyId={propertyId} date={date} />,
          },
        ]
      : []),
    ...(can('housekeeping.update')
      ? [
          {
            key: 'mine',
            label: t('hk.tabs.mine'),
            children: <MineTab propertyId={propertyId} date={date} />,
          },
        ]
      : []),
    ...(stock && propertyId
      ? [
          {
            key: 'amenities',
            label: t('hk.tabs.amenities'),
            children: (
              <>
                <ConsumePanel propertyId={propertyId} />
                <MinibarCountPanel propertyId={propertyId} />
              </>
            ),
          },
        ]
      : []),
  ];

  return (
    <>
      <PageHeader title={t('hk.title')} subtitle={t('hk.subtitle')} />
      <Flex gap={12} wrap style={{ marginBottom: 16 }}>
        <PropertySelect />
        <DateInput
          aria-label={t('date')}
          value={date}
          onChange={(v: string) => setDate(v || todayLocal())}
          style={{ width: 160 }}
        />
      </Flex>
      {propertyId ? <Tabs activeKey={tab} onChange={setTab} items={items} /> : <NoProperty />}
    </>
  );
}

// ───────────────────────────── board ─────────────────────────────

function useRefreshOnHkEvents(propertyId: string | null) {
  const qc = useQueryClient();
  useRealtimeEvents(HK_EVENTS, (_type, payload) => {
    if (payload['propertyId'] && payload['propertyId'] !== propertyId) return;
    void qc.invalidateQueries({ queryKey: opsKeys.board });
    void qc.invalidateQueries({ queryKey: opsKeys.plan });
    void qc.invalidateQueries({ queryKey: opsKeys.mine });
  });
}

function BoardTab({ propertyId, date }: { propertyId: string | null; date: string }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [status, setStatus] = useState<string>();
  const [onlyArrivals, setOnlyArrivals] = useState(false);
  const [history, setHistory] = useState<BoardRoom | null>(null);
  const [issue, setIssue] = useState<BoardRoom | null>(null);
  useRefreshOnHkEvents(propertyId);

  const board = useQuery({
    queryKey: [...opsKeys.board, propertyId, date],
    queryFn: () => get<Board>(`/housekeeping/board${qs({ propertyId, date })}`),
    enabled: !!propertyId,
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: opsKeys.board });
  const move = useMutation({
    mutationFn: (v: { roomId: string; status: string }) =>
      post(`/housekeeping/rooms/${v.roomId}/status`, { status: v.status }),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });
  const inspect = useMutation({
    mutationFn: (v: { roomId: string; passed: boolean }) =>
      post(`/housekeeping/rooms/${v.roomId}/inspect`, { passed: v.passed }),
    onSuccess: refresh,
    onError: (e) => void message.error(toMessage(e)),
  });

  const rooms = (board.data?.rooms ?? []).filter(
    (r) => (!status || r.status === status) && (!onlyArrivals || (r.arrival && !r.readyForArrival)),
  );
  const summary = board.data?.summary ?? {};

  return (
    <>
      <Flex gap={8} wrap align="center" style={{ marginBottom: 12 }}>
        {(['DIRTY', 'IN_PROGRESS', 'CLEAN', 'INSPECTED', 'OUT_OF_SERVICE'] as const).map((s) => (
          <Tag.CheckableTag
            key={s}
            checked={status === s}
            onChange={(on) => setStatus(on ? s : undefined)}
          >
            {t(`hk.status.${s}`)} · {summary[s] ?? 0}
          </Tag.CheckableTag>
        ))}
        <Tag.CheckableTag checked={onlyArrivals} onChange={setOnlyArrivals}>
          {t('hk.arrivalsNotReady')} · {summary['arrivalsNotReady'] ?? 0}
        </Tag.CheckableTag>
        <Button icon={<ReloadOutlined />} aria-label={t('refresh')} onClick={refresh} />
      </Flex>
      <QueryState
        loading={board.isLoading}
        error={board.isError}
        errorMessage={board.isError ? toMessage(board.error) : undefined}
        onRetry={() => void board.refetch()}
        empty={(board.data?.rooms.length ?? 0) === 0}
        emptyText={t('hk.empty')}
      >
        <Table<BoardRoom>
          rowKey="roomId"
          size="small"
          dataSource={rooms}
          pagination={false}
          scroll={{ x: 'max-content' }}
          locale={{ emptyText: t('hk.noMatch') }}
          columns={[
            {
              title: t('hk.room'),
              key: 'room',
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  <strong>{r.number}</strong>
                  <small>
                    {r.roomTypeName}
                    {r.floor ? ` · ${t('hk.floor', { floor: r.floor })}` : ''}
                  </small>
                </Space>
              ),
            },
            {
              title: t('hk.statusLabel'),
              key: 'status',
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  <HkStatusTag status={r.status} />
                  {r.blockedUntil ? (
                    <small>{t('hk.outUntil', { date: r.blockedUntil })}</small>
                  ) : null}
                </Space>
              ),
            },
            {
              title: t('hk.occupancy'),
              key: 'occ',
              render: (_: unknown, r) => t(`hk.occupancyValue.${r.occupancy}`),
            },
            {
              title: t('hk.today'),
              key: 'today',
              render: (_: unknown, r) => (
                <Space direction="vertical" size={0}>
                  {r.arrival ? (
                    <span>
                      {t('hk.arrival')} · {r.arrival.reservationNumber}{' '}
                      {r.readyForArrival ? (
                        <Tag color="green">{t('hk.ready')}</Tag>
                      ) : (
                        <Tag color="red">{t('hk.notReady')}</Tag>
                      )}
                    </span>
                  ) : null}
                  {r.departure ? (
                    <span>
                      {t('hk.departure')} · {r.departure.reservationNumber}
                    </span>
                  ) : null}
                  {!r.arrival && !r.departure ? '—' : null}
                </Space>
              ),
            },
            {
              title: t('priorityLabel'),
              key: 'priority',
              render: (_: unknown, r) => <PriorityTag priority={r.priority} />,
            },
            {
              title: t('hk.assignedTo'),
              key: 'agent',
              render: (_: unknown, r) => r.task?.assignedToName ?? '—',
            },
            {
              title: t('actions'),
              key: 'actions',
              render: (_: unknown, r) => (
                <Space wrap>
                  {can('housekeeping.update') && r.status === 'DIRTY' ? (
                    <Button
                      size="small"
                      onClick={() => move.mutate({ roomId: r.roomId, status: 'IN_PROGRESS' })}
                    >
                      {t('hk.actions.start')}
                    </Button>
                  ) : null}
                  {can('housekeeping.update') &&
                  (r.status === 'IN_PROGRESS' || r.status === 'DIRTY') ? (
                    <Button
                      size="small"
                      type="primary"
                      onClick={() => move.mutate({ roomId: r.roomId, status: 'CLEAN' })}
                    >
                      {t('hk.actions.finish')}
                    </Button>
                  ) : null}
                  {can('housekeeping.inspect') && r.status === 'CLEAN' ? (
                    <>
                      <Button
                        size="small"
                        type="primary"
                        onClick={() => inspect.mutate({ roomId: r.roomId, passed: true })}
                      >
                        {t('hk.actions.inspectPass')}
                      </Button>
                      <Button
                        size="small"
                        danger
                        onClick={() => inspect.mutate({ roomId: r.roomId, passed: false })}
                      >
                        {t('hk.actions.inspectFail')}
                      </Button>
                    </>
                  ) : null}
                  {can('housekeeping.update') &&
                  (r.status === 'CLEAN' || r.status === 'INSPECTED') ? (
                    <Button
                      size="small"
                      onClick={() => move.mutate({ roomId: r.roomId, status: 'DIRTY' })}
                    >
                      {t('hk.actions.markDirty')}
                    </Button>
                  ) : null}
                  {can('maintenance.create') ? (
                    <Button
                      size="small"
                      icon={<ToolOutlined />}
                      aria-label={t('hk.actions.issue')}
                      onClick={() => setIssue(r)}
                    >
                      {r.openMaintenance ? `(${r.openMaintenance})` : null}
                    </Button>
                  ) : null}
                  <Button size="small" onClick={() => setHistory(r)}>
                    {t('hk.actions.history')}
                  </Button>
                </Space>
              ),
            },
          ]}
        />
      </QueryState>
      {history ? <HistoryDrawer room={history} onClose={() => setHistory(null)} /> : null}
      {issue ? (
        <IssueModal
          roomId={issue.roomId}
          roomNumber={issue.number}
          onClose={() => setIssue(null)}
        />
      ) : null}
    </>
  );
}

function HistoryDrawer({ room, onClose }: { room: BoardRoom; onClose: () => void }) {
  const { t, i18n } = useTranslation('operations');
  const q = useQuery({
    queryKey: ['hk-history', room.roomId],
    queryFn: () => get<{ items: HkHistoryEntry[] }>(`/housekeeping/rooms/${room.roomId}/history`),
  });
  return (
    <Drawer
      open
      width="min(420px, 100vw)"
      title={t('hk.historyTitle', { room: room.number })}
      onClose={onClose}
    >
      <QueryState
        loading={q.isLoading}
        error={q.isError}
        onRetry={() => void q.refetch()}
        empty={(q.data?.items.length ?? 0) === 0}
        emptyText={t('hk.historyEmpty')}
      >
        <Timeline
          items={(q.data?.items ?? []).map((h) => ({
            children: (
              <Space direction="vertical" size={0}>
                <span>
                  {h.from ? `${t(`hk.status.${h.from}`)} → ` : ''}
                  <strong>{t(`hk.status.${h.to}`)}</strong>
                </span>
                <small>
                  {new Date(h.at).toLocaleString(i18n.language)}
                  {h.userName ? ` · ${h.userName}` : ''}
                </small>
                {h.reason ? <small>{h.reason}</small> : null}
              </Space>
            ),
          }))}
        />
      </QueryState>
    </Drawer>
  );
}

/** Problem report from a room: becomes a maintenance request (priority, description). */
export function IssueModal({
  roomId,
  roomNumber,
  onClose,
}: {
  roomId: string;
  roomNumber: string;
  onClose: () => void;
}) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<Priority>('NORMAL');
  const run = useMutation({
    mutationFn: () =>
      post(`/housekeeping/rooms/${roomId}/issue`, {
        title: title.trim(),
        priority,
        ...(description.trim() ? { description: description.trim() } : {}),
      }),
    onSuccess: () => {
      void message.success(t('hk.issueSent'));
      void qc.invalidateQueries({ queryKey: opsKeys.board });
      void qc.invalidateQueries({ queryKey: opsKeys.mine });
      onClose();
    },
  });
  return (
    <Modal
      open
      title={t('hk.issueTitle', { room: roomNumber })}
      onCancel={onClose}
      okText={t('hk.issueSend')}
      cancelText={t('close')}
      okButtonProps={{ disabled: title.trim().length < 2, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Form layout="vertical">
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
      </Form>
      {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
    </Modal>
  );
}

// ───────────────────────────── plan of the day ─────────────────────────────

function PlanTab({ propertyId, date }: { propertyId: string | null; date: string }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const qc = useQueryClient();
  const [generating, setGenerating] = useState(false);
  useRefreshOnHkEvents(propertyId);

  const plan = useQuery({
    queryKey: [...opsKeys.plan, propertyId, date],
    queryFn: () => get<Plan>(`/housekeeping/plan${qs({ propertyId, date })}`),
    enabled: !!propertyId,
  });
  const agents = useQuery({
    queryKey: [...opsKeys.agents, propertyId],
    queryFn: () => get<{ items: Agent[] }>(`/housekeeping/agents${qs({ propertyId })}`),
    enabled: !!propertyId,
  });
  const assign = useMutation({
    mutationFn: (v: { taskId: string; assignedToId: string | null }) =>
      post(`/housekeeping/tasks/${v.taskId}/assign`, { assignedToId: v.assignedToId }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: opsKeys.plan }),
    onError: (e) => void message.error(toMessage(e)),
  });

  const tasks = plan.data?.tasks ?? [];
  const groups = new Map<string, { name: string; tasks: PlanTask[] }>();
  for (const task of tasks) {
    const key = task.assignedToId ?? '';
    const g = groups.get(key) ?? { name: task.assignedToName ?? t('hk.unassigned'), tasks: [] };
    g.tasks.push(task);
    groups.set(key, g);
  }
  const options = (agents.data?.items ?? []).map((a) => ({ value: a.id, label: a.name }));

  return (
    <>
      <Flex justify="space-between" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Text type="secondary">{t('hk.planHelp')}</Typography.Text>
        <Button type="primary" onClick={() => setGenerating(true)}>
          {t('hk.generate')}
        </Button>
      </Flex>
      <QueryState
        loading={plan.isLoading}
        error={plan.isError}
        errorMessage={plan.isError ? toMessage(plan.error) : undefined}
        onRetry={() => void plan.refetch()}
        empty={tasks.length === 0}
        emptyText={t('hk.planEmpty')}
      >
        <Flex vertical gap={12}>
          {[...groups.entries()].map(([agentId, g]) => (
            <Card
              key={agentId || 'none'}
              size="small"
              title={g.name}
              extra={
                agentId ? (
                  <span>{t('hk.minutes', { count: plan.data?.loads[agentId] ?? 0 })}</span>
                ) : null
              }
            >
              <List
                dataSource={g.tasks}
                renderItem={(task) => (
                  <List.Item
                    actions={[
                      <Select
                        key="assign"
                        size="small"
                        allowClear
                        style={{ minWidth: 150 }}
                        aria-label={t('hk.reassign')}
                        placeholder={t('hk.reassign')}
                        value={task.assignedToId ?? undefined}
                        options={options}
                        disabled={task.status === 'DONE' || task.status === 'INSPECTED'}
                        onChange={(v: string | undefined) =>
                          assign.mutate({ taskId: task.id, assignedToId: v ?? null })
                        }
                      />,
                    ]}
                  >
                    <Space wrap>
                      <strong>{task.roomNumber}</strong>
                      <Tag>{t(`hk.taskType.${task.type}`, { defaultValue: task.type })}</Tag>
                      <Tag color={task.status === 'TODO' ? 'default' : 'green'}>
                        {t(`hk.taskStatus.${task.status}`, { defaultValue: task.status })}
                      </Tag>
                      {task.estimatedMinutes ? (
                        <small>{t('hk.minutes', { count: task.estimatedMinutes })}</small>
                      ) : null}
                    </Space>
                  </List.Item>
                )}
              />
            </Card>
          ))}
        </Flex>
      </QueryState>
      {generating && propertyId ? (
        <GenerateModal
          propertyId={propertyId}
          date={date}
          agents={agents.data?.items ?? []}
          onClose={() => setGenerating(false)}
          onDone={(r) => {
            setGenerating(false);
            void message.success(t('hk.generated', { count: r.created }));
            if (r.overloaded.length) void message.warning(t('hk.overloaded'));
            void qc.invalidateQueries({ queryKey: opsKeys.plan });
            void qc.invalidateQueries({ queryKey: opsKeys.board });
          }}
        />
      ) : null}
    </>
  );
}

function GenerateModal({
  propertyId,
  date,
  agents,
  onClose,
  onDone,
}: {
  propertyId: string;
  date: string;
  agents: Agent[];
  onClose: () => void;
  onDone: (r: GenerateResult) => void;
}) {
  const { t } = useTranslation('operations');
  const toMessage = useOpsError();
  const [agentIds, setAgentIds] = useState<string[]>(agents.map((a) => a.id));
  const [stayovers, setStayovers] = useState(true);
  const run = useMutation({
    mutationFn: () =>
      post<GenerateResult>('/housekeeping/plan/generate', {
        propertyId,
        date,
        agentIds,
        includeStayovers: stayovers,
      }),
    onSuccess: onDone,
  });
  return (
    <Modal
      open
      title={t('hk.generateTitle')}
      onCancel={onClose}
      okText={t('hk.generateConfirm')}
      cancelText={t('close')}
      okButtonProps={{ disabled: agentIds.length === 0, loading: run.isPending }}
      onOk={() => run.mutate()}
    >
      <Flex vertical gap={12}>
        <label>
          <div>{t('hk.agents')}</div>
          <Select
            mode="multiple"
            style={{ width: '100%' }}
            aria-label={t('hk.agents')}
            value={agentIds}
            onChange={setAgentIds}
            options={agents.map((a) => ({ value: a.id, label: a.name }))}
            notFoundContent={<Empty description={t('hk.noAgents')} />}
          />
        </label>
        <Checkbox checked={stayovers} onChange={(e) => setStayovers(e.target.checked)}>
          {t('hk.includeStayovers')}
        </Checkbox>
        {run.error ? <Alert type="error" showIcon message={toMessage(run.error)} /> : null}
      </Flex>
    </Modal>
  );
}

// ───────────────────────────── agent mobile view ─────────────────────────────

const NEXT: Record<string, { to: string; label: string } | undefined> = {
  DIRTY: { to: 'IN_PROGRESS', label: 'start' },
  IN_PROGRESS: { to: 'CLEAN', label: 'finish' },
};

/** One screen, one button per transition: the agent's rooms of the day. */
function MineTab({ propertyId, date }: { propertyId: string | null; date: string }) {
  const { t } = useTranslation('operations');
  const { message } = AntApp.useApp();
  const toMessage = useOpsError();
  const { can } = useCan();
  const qc = useQueryClient();
  const [issue, setIssue] = useState<MyRoom | null>(null);
  const [found, setFound] = useState<MyRoom | null>(null);
  useRefreshOnHkEvents(propertyId);

  const mine = useQuery({
    queryKey: [...opsKeys.mine, propertyId, date],
    queryFn: () => get<MyRooms>(`/housekeeping/my-rooms${qs({ propertyId, date })}`),
    enabled: !!propertyId,
  });
  const move = useMutation({
    mutationFn: (v: { roomId: string; status: string }) =>
      post(`/housekeeping/rooms/${v.roomId}/status`, { status: v.status }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: opsKeys.mine });
      void qc.invalidateQueries({ queryKey: opsKeys.board });
    },
    onError: (e) => void message.error(toMessage(e)),
  });

  const items = mine.data?.items ?? [];
  const done = items.filter((i) => i.roomStatus === 'CLEAN' || i.roomStatus === 'INSPECTED').length;

  return (
    <div style={{ maxWidth: 560, margin: '0 auto' }}>
      <Flex align="center" gap={12} style={{ marginBottom: 12 }}>
        <Progress
          style={{ flex: 1 }}
          percent={items.length ? Math.round((done / items.length) * 100) : 0}
          aria-label={t('hk.progress')}
        />
        <span>
          {done}/{items.length}
        </span>
        <Button
          icon={<ReloadOutlined />}
          aria-label={t('refresh')}
          onClick={() => void mine.refetch()}
        />
      </Flex>
      <QueryState
        loading={mine.isLoading}
        error={mine.isError}
        errorMessage={mine.isError ? toMessage(mine.error) : undefined}
        onRetry={() => void mine.refetch()}
        empty={items.length === 0}
        emptyText={t('hk.mineEmpty')}
      >
        <Flex vertical gap={12}>
          {items.map((r) => {
            const next = NEXT[r.roomStatus];
            return (
              <Card
                key={r.id}
                size="small"
                data-testid={`mine-${r.roomNumber}`}
                title={
                  <Space wrap>
                    <strong style={{ fontSize: 20 }}>{r.roomNumber}</strong>
                    <HkStatusTag status={r.roomStatus} />
                  </Space>
                }
                extra={<PriorityTag priority={r.priority} />}
              >
                <Space wrap style={{ marginBottom: 8 }}>
                  <Tag>{t(`hk.taskType.${r.type}`, { defaultValue: r.type })}</Tag>
                  {r.occupancy === 'OCCUPIED' ? <Tag>{t('hk.occupancyValue.OCCUPIED')}</Tag> : null}
                  {r.arrivalToday ? <Tag color="blue">{t('hk.arrival')}</Tag> : null}
                  {r.departureToday ? <Tag color="purple">{t('hk.departure')}</Tag> : null}
                  {r.openMaintenance ? (
                    <Tag color="orange">{t('hk.openIssues', { count: r.openMaintenance })}</Tag>
                  ) : null}
                </Space>
                {r.outOfService ? (
                  <Alert type="warning" showIcon message={t('hk.outOfServiceNote')} />
                ) : next ? (
                  <Button
                    type="primary"
                    size="large"
                    block
                    loading={move.isPending && move.variables?.roomId === r.roomId}
                    onClick={() => move.mutate({ roomId: r.roomId, status: next.to })}
                  >
                    {t(`hk.actions.${next.label}`)}
                  </Button>
                ) : (
                  <Alert type="success" showIcon message={t('hk.awaitingInspection')} />
                )}
                <Flex gap={8} wrap style={{ marginTop: 8 }}>
                  {can('maintenance.create') ? (
                    <Button icon={<ToolOutlined />} style={{ flex: 1 }} onClick={() => setIssue(r)}>
                      {t('hk.actions.issue')}
                    </Button>
                  ) : null}
                  {can('lost_found.declare') ? (
                    <Button
                      icon={<SearchOutlined />}
                      style={{ flex: 1 }}
                      onClick={() => setFound(r)}
                    >
                      {t('hk.actions.foundItem')}
                    </Button>
                  ) : null}
                </Flex>
              </Card>
            );
          })}
        </Flex>
      </QueryState>
      {issue ? (
        <IssueModal
          roomId={issue.roomId}
          roomNumber={issue.roomNumber}
          onClose={() => setIssue(null)}
        />
      ) : null}
      {found && propertyId ? (
        <DeclareFoundModal
          propertyId={propertyId}
          room={{ id: found.roomId, number: found.roomNumber }}
          onClose={() => setFound(null)}
        />
      ) : null}
    </div>
  );
}
