import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';

import { AppShell, filterModules, useSessionStore } from '@hm/ui';

import { useUnreadMessages } from '../messaging/api';
import { modules } from '../modules';
import { BillingBanners } from './BillingBanners';
import { HeaderBar } from './HeaderBar';
import { ImpersonationBanner } from './ImpersonationBanner';
import { SuspendedModal } from './SuspendedModal';
import { useTenantBranding } from './TenantTheme';

export function ShellLayout() {
  const { t } = useTranslation();
  const branding = useTenantBranding();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const features = useSessionStore((s) => s.features);
  const permissions = useSessionStore((s) => s.permissions);

  const visible = filterModules(modules, { features, permissions });
  const unread = useUnreadMessages(visible.some((m) => m.key === 'messages'));
  const current = [...modules]
    .sort((a, b) => b.path.length - a.path.length)
    .find((m) => pathname === m.path || pathname.startsWith(`${m.path}/`));

  return (
    <AppShell
      brandName={branding.name}
      logoUrl={branding.logoUrl}
      branding={branding}
      items={visible.map((m) => ({
        key: m.key,
        label: t(m.labelKey),
        icon: m.icon,
        path: m.path,
        ...(m.key === 'messages' && unread > 0 ? { badge: unread } : {}),
      }))}
      selectedKey={current?.key}
      onNavigate={(path) => navigate(path)}
      header={<HeaderBar />}
      navLabel={t('nav:main')}
      skipLabel={t('skipToContent')}
    >
      <ImpersonationBanner />
      <BillingBanners />
      <Outlet />
      <SuspendedModal />
    </AppShell>
  );
}
