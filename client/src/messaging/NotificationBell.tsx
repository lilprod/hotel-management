import { BellOutlined, SettingOutlined } from '@ant-design/icons';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Badge, Button, Empty, Flex, Popover, Segmented, Spin, Typography, theme } from 'antd';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { useCan } from '../auth/useCan';
import { useSocketEvents } from '../reservations/realtime';
import { msgKeys, noticeApi } from './api';
import type { Notice } from './api';

export const NOTIFICATION_PREFERENCES_PATH = '/account/notifications';

function ago(iso: string, lang: string): string {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return new Intl.DateTimeFormat(
    lang,
    sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: '2-digit', month: 'short' },
  ).format(d);
}

function Panel({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation('messages');
  const { token } = theme.useToken();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [onlyUnread, setOnlyUnread] = useState(false);
  const q = useQuery({
    queryKey: [...msgKeys.notices, onlyUnread],
    queryFn: () => noticeApi.list(onlyUnread),
  });
  const refresh = () => void qc.invalidateQueries({ queryKey: msgKeys.notices });
  const mark = useMutation({ mutationFn: noticeApi.read, onSuccess: refresh });
  const markAll = useMutation({ mutationFn: noticeApi.readAll, onSuccess: refresh });
  const open = (n: Notice) => {
    if (!n.read) mark.mutate(n.id);
    // Only in-app paths: a notification never navigates to an external address.
    if (n.link && n.link.startsWith('/') && !n.link.startsWith('//')) {
      onClose();
      navigate(n.link);
    }
  };
  const items = q.data?.items ?? [];
  return (
    <div style={{ width: 'min(380px, calc(100vw - 32px))' }}>
      <Flex justify="space-between" align="center" gap={8} style={{ marginBottom: 8 }}>
        <Segmented
          size="small"
          value={onlyUnread ? 'unread' : 'all'}
          onChange={(v) => setOnlyUnread(v === 'unread')}
          options={[
            { value: 'all', label: t('bell.all') },
            { value: 'unread', label: t('bell.onlyUnread') },
          ]}
        />
        <Button
          type="link"
          size="small"
          disabled={!q.data?.unread}
          loading={markAll.isPending}
          onClick={() => markAll.mutate()}
        >
          {t('bell.markAll')}
        </Button>
      </Flex>
      <div style={{ maxHeight: 400, overflowY: 'auto', margin: '0 -12px' }}>
        {q.isLoading ? (
          <Flex justify="center" style={{ padding: 24 }}>
            <Spin />
          </Flex>
        ) : items.length === 0 ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={
              <span>
                {t('bell.empty')}
                <br />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t('bell.emptyHint')}
                </Typography.Text>
              </span>
            }
          />
        ) : (
          <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {items.map((n) => (
              <li key={n.id}>
                <button
                  type="button"
                  onClick={() => open(n)}
                  style={{
                    display: 'flex',
                    gap: 10,
                    width: '100%',
                    textAlign: 'start',
                    padding: '10px 12px',
                    border: 0,
                    borderBottom: `1px solid ${token.colorBorderSecondary}`,
                    background: n.read
                      ? 'transparent'
                      : `color-mix(in srgb, ${token.colorPrimary} 12%, transparent)`,
                    color: token.colorText,
                    font: 'inherit',
                    cursor: 'pointer',
                  }}
                >
                  <span
                    aria-hidden
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: '50%',
                      marginTop: 6,
                      flex: 'none',
                      background: n.read ? 'transparent' : token.colorPrimary,
                    }}
                  />
                  <span style={{ flex: 1, minWidth: 0 }}>
                    <Typography.Text strong={!n.read} style={{ display: 'block' }}>
                      {n.title}
                    </Typography.Text>
                    {n.body ? (
                      <Typography.Text
                        type="secondary"
                        ellipsis
                        style={{ display: 'block', fontSize: 13 }}
                      >
                        {n.body}
                      </Typography.Text>
                    ) : null}
                  </span>
                  <Typography.Text type="secondary" style={{ fontSize: 12, flex: 'none' }}>
                    {ago(n.createdAt, i18n.language)}
                  </Typography.Text>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
      <Flex justify="flex-end" style={{ marginTop: 8 }}>
        <Button
          type="text"
          size="small"
          icon={<SettingOutlined />}
          onClick={() => {
            onClose();
            navigate(NOTIFICATION_PREFERENCES_PATH);
          }}
        >
          {t('bell.preferences')}
        </Button>
      </Flex>
    </div>
  );
}

/** Bell of the header: unread counter (live), panel with the latest notifications. */
export function NotificationBell() {
  const { t } = useTranslation(['messages', 'common']);
  const { can } = useCan();
  const allowed = can('messaging.read');
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const count = useQuery({
    queryKey: [...msgKeys.notices, 'count'],
    queryFn: noticeApi.count,
    enabled: allowed,
    staleTime: 30_000,
    select: (p) => p.unread,
  });
  useSocketEvents(allowed ? ['notification.created'] : [], () => {
    void qc.invalidateQueries({ queryKey: msgKeys.notices });
  });
  const unread = count.data ?? 0;
  const label =
    unread > 0 ? t('messages:bell.unreadCount', { count: unread }) : t('common:notifications');
  return (
    <Popover
      trigger="click"
      placement="bottomRight"
      arrow={false}
      title={t('messages:bell.title')}
      open={open && allowed}
      onOpenChange={setOpen}
      content={<Panel onClose={() => setOpen(false)} />}
      destroyOnHidden
    >
      <Badge count={unread} overflowCount={99} size="small" offset={[-4, 4]}>
        <Button type="text" icon={<BellOutlined />} aria-label={label} disabled={!allowed} />
      </Badge>
    </Popover>
  );
}
