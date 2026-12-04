import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink } from 'react-router-dom';

import { PageHero } from '../../components/PageHero';
import '../sections.css';
import './account.css';

/** Sub-navigation of the signed-in area. */
export function AccountNav() {
  const { t } = useTranslation('account');
  const links = [
    { to: '/account', label: t('nav.profile'), end: true },
    { to: '/account/reservations', label: t('nav.reservations'), end: false },
    { to: '/account/stay', label: t('nav.stay'), end: false },
    { to: '/account/billing', label: t('nav.billing'), end: false },
    { to: '/account/privacy', label: t('nav.privacy'), end: false },
  ];
  return (
    <nav className="subnav" aria-label={t('navLabel')}>
      {links.map((l) => (
        <NavLink key={l.to} to={l.to} end={l.end} className="subnav-link">
          {l.label}
        </NavLink>
      ))}
    </nav>
  );
}

/** Hero (the page's h1) + sub-navigation + content. */
export function AccountShell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <PageHero titleId="account-page-title" title={title} photo="garden" />
      <section className="section">
        <div className="container">
          <AccountNav />
          {children}
        </div>
      </section>
    </>
  );
}

export { shortDate } from '../../lib/dates';
