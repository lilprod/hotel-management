import {
  BellOutlined,
  CreditCardOutlined,
  LoginOutlined,
  LogoutOutlined,
  PlusOutlined,
  UserOutlined,
} from '@ant-design/icons';
import { Button, Dropdown, Grid, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { LanguageSwitch, ThemeToggle, useSessionStore } from '@hm/ui';

import { logout } from '../auth/session';
import { useCan } from '../auth/useCan';
import { SUBSCRIPTION_PATH } from '../billing/common';
import { NOTIFICATION_PREFERENCES_PATH, NotificationBell } from '../messaging/NotificationBell';

export function HeaderBar() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const screens = Grid.useBreakpoint();
  const user = useSessionStore((s) => s.user);
  const { can } = useCan();

  const actions = [
    { key: 'booking', label: t('newBooking'), path: '/reservations/new', icon: <PlusOutlined /> },
    {
      key: 'check-in',
      label: t('checkIn'),
      path: '/front-desk?tab=arrivals',
      icon: <LoginOutlined />,
    },
    {
      key: 'check-out',
      label: t('checkOut'),
      path: '/front-desk?tab=departures',
      icon: <LogoutOutlined />,
    },
  ];

  return (
    <>
      {screens.md ? (
        <Space role="group" aria-label={t('quickActions')} size={8}>
          {actions.map((a, i) => (
            <Button
              key={a.key}
              size="small"
              type={i === 0 ? 'primary' : 'default'}
              icon={a.icon}
              onClick={() => navigate(a.path)}
            >
              {a.label}
            </Button>
          ))}
        </Space>
      ) : (
        <Dropdown
          trigger={['click']}
          menu={{
            items: actions.map((a) => ({ key: a.key, label: a.label, icon: a.icon })),
            onClick: ({ key }) => {
              const action = actions.find((a) => a.key === key);
              if (action) navigate(action.path);
            },
          }}
        >
          <Button
            type="primary"
            size="small"
            icon={<PlusOutlined />}
            aria-label={t('quickActions')}
          />
        </Dropdown>
      )}
      <LanguageSwitch label={t('language')} />
      <ThemeToggle label={t('toggleTheme')} />
      <NotificationBell />
      <Dropdown
        trigger={['click']}
        menu={{
          items: [
            { key: 'profile', label: t('profile'), icon: <UserOutlined /> },
            ...(can('messaging.read')
              ? [{ key: 'notifications', label: t('messages:prefs.title'), icon: <BellOutlined /> }]
              : []),
            ...(can('billing.manage')
              ? [
                  {
                    key: 'subscription',
                    label: t('nav:subscription'),
                    icon: <CreditCardOutlined />,
                  },
                ]
              : []),
            { type: 'divider' },
            { key: 'logout', label: t('logout'), icon: <LogoutOutlined /> },
          ],
          onClick: ({ key }) => {
            if (key === 'profile') navigate('/account');
            if (key === 'notifications') navigate(NOTIFICATION_PREFERENCES_PATH);
            if (key === 'subscription') navigate(SUBSCRIPTION_PATH);
            if (key === 'logout') void logout().then(() => navigate('/login'));
          },
        }}
      >
        <Button type="text" icon={<UserOutlined />} aria-label={t('userMenu')}>
          {screens.md ? user?.name : null}
        </Button>
      </Dropdown>
    </>
  );
}
