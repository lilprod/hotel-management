import { LoginOutlined, LogoutOutlined, TabletOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Descriptions,
  Empty,
  List,
  Space,
  Tag,
  Typography,
  message,
} from 'antd';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { useCan } from '../auth/useCan';
import { hKeys, hget, hpost, minutesLabel } from './api';
import type { MyClock, TimeEntry } from './api';
import { QueryState, useMyEmployee, useStaffError } from './common';

export function EntryTags({ e }: { e: TimeEntry }) {
  const { t } = useTranslation('staff');
  return (
    <Space size={4} wrap>
      {e.open ? <Tag color="processing">{t('clock.open')}</Tag> : null}
      {e.lateMinutes > 0 ? <Tag color="orange">{t('clock.late', { n: e.lateMinutes })}</Tag> : null}
      {e.earlyLeaveMinutes > 0 ? (
        <Tag color="orange">{t('clock.early', { n: e.earlyLeaveMinutes })}</Tag>
      ) : null}
      {e.overtimeMinutes > 0 ? (
        <Tag color="blue">{t('clock.overtime', { n: e.overtimeMinutes })}</Tag>
      ) : null}
      {e.anomaly === 'NO_SHIFT' ? <Tag>{t('clock.noShift')}</Tag> : null}
      {e.anomaly === 'MISSING_CLOCK_OUT' ? <Tag color="red">{t('clock.missingOut')}</Tag> : null}
      {e.corrected ? <Tag color="purple">{t('clock.corrected')}</Tag> : null}
    </Space>
  );
}

/** « My clock »: clock in / out from my account, today's shifts and my last entries (OP-42). */
export function TimeclockTab() {
  const { t } = useTranslation('staff');
  const { can } = useCan();
  const qc = useQueryClient();
  const staffError = useStaffError();
  const me = useMyEmployee();
  const q = useQuery({
    queryKey: hKeys.clock,
    queryFn: () => hget<MyClock>('/me/clock'),
    enabled: !!me.data,
    refetchInterval: 60_000,
  });
  const act = useMutation({
    mutationFn: (kind: 'in' | 'out') => hpost<TimeEntry>(`/me/clock-${kind}`),
    onSuccess: (_e, kind) => {
      void message.success(t(kind === 'in' ? 'clock.clockedIn' : 'clock.clockedOut'));
      void qc.invalidateQueries({ queryKey: hKeys.all });
    },
    onError: (err) => void message.error(staffError(err)),
  });

  if (me.isLoading)
    return (
      <QueryState loading error={null} onRetry={() => undefined} empty={false} emptyText="">
        {null}
      </QueryState>
    );
  if (!me.data)
    return (
      <Alert type="info" showIcon message={t('clock.noFile')} description={t('clock.noFileHelp')} />
    );
  const open = q.data?.open ?? null;
  return (
    <QueryState
      loading={q.isLoading}
      error={q.error}
      onRetry={() => void q.refetch()}
      empty={false}
      emptyText=""
    >
      <Card style={{ marginBottom: 16 }}>
        <Space direction="vertical" size="middle" style={{ width: '100%' }}>
          <Typography.Title level={4} style={{ margin: 0 }}>
            {open
              ? t('clock.since', { time: open.localIn.slice(11, 16) })
              : t('clock.notClockedIn')}
          </Typography.Title>
          {q.data?.todayShifts.length ? (
            <Typography.Text type="secondary">
              {t('clock.todayShift', {
                shifts: q.data.todayShifts
                  .map((s) => `${s.localStart.slice(11, 16)}–${s.localEnd.slice(11, 16)}`)
                  .join(', '),
              })}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">{t('clock.noShiftToday')}</Typography.Text>
          )}
          <Space wrap>
            {open ? (
              <Button
                size="large"
                type="primary"
                danger
                icon={<LogoutOutlined />}
                loading={act.isPending}
                onClick={() => act.mutate('out')}
              >
                {t('clock.out')}
              </Button>
            ) : (
              <Button
                size="large"
                type="primary"
                icon={<LoginOutlined />}
                loading={act.isPending}
                onClick={() => act.mutate('in')}
              >
                {t('clock.in')}
              </Button>
            )}
            {can('hr.timeclock.kiosk') ? (
              <Link to="/staff/kiosk">
                <Button size="large" icon={<TabletOutlined />}>
                  {t('clock.openKiosk')}
                </Button>
              </Link>
            ) : null}
          </Space>
          {q.data ? (
            <Typography.Text type="secondary">
              {t('clock.timezone', { tz: q.data.timezone })}
            </Typography.Text>
          ) : null}
        </Space>
      </Card>
      <Card title={t('clock.recent')}>
        {q.data?.recent.length ? (
          <List
            dataSource={q.data.recent}
            renderItem={(e) => (
              <List.Item>
                <Descriptions size="small" column={{ xs: 1, sm: 3 }} style={{ width: '100%' }}>
                  <Descriptions.Item label={t('timesheets.date')}>{e.workDate}</Descriptions.Item>
                  <Descriptions.Item label={t('clock.hours')}>
                    {e.localIn.slice(11, 16)} → {e.localOut ? e.localOut.slice(11, 16) : '…'}
                  </Descriptions.Item>
                  <Descriptions.Item label={t('timesheets.worked')}>
                    {minutesLabel(e.workedMinutes)}
                  </Descriptions.Item>
                </Descriptions>
                <EntryTags e={e} />
              </List.Item>
            )}
          />
        ) : (
          <Empty description={t('clock.noEntries')} />
        )}
      </Card>
    </QueryState>
  );
}
